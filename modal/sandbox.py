"""Sandbox lifecycle management.

Handles creation, service startup, and teardown of sandboxed environments.
Each sandbox provides: OpenCode agent, VS Code, VNC viewer, terminal, and dev server.
"""

from __future__ import annotations

import logging
import subprocess
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Optional

logger = logging.getLogger(__name__)


class ServiceStatus(str, Enum):
    """Status of a service running in the sandbox."""

    STARTING = "starting"
    RUNNING = "running"
    STOPPED = "stopped"
    FAILED = "failed"


@dataclass
class ServiceInfo:
    """Information about a running service in the sandbox."""

    name: str
    port: int
    status: ServiceStatus = ServiceStatus.STOPPED
    pid: Optional[int] = None
    url: Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "port": self.port,
            "status": self.status.value,
            "pid": self.pid,
            "url": self.url,
        }


# Port assignments for sandbox services
PORTS = {
    "opencode": 8080,
    "vscode": 8081,
    "vnc": 5900,
    "websockify": 6080,
    "dev_server": 3000,
    "terminal": 7681,
}


@dataclass
class Sandbox:
    """A sandboxed development environment with all services.

    Each sandbox runs inside a Modal container and provides:
    - OpenCode agent server (port 8080)
    - VS Code / code-server (port 8081)
    - VNC display via Xvfb + fluxbox + x11vnc (port 5900, websockify on 6080)
    - Web terminal via ttyd (port 7681)
    - Dev server (port 3000)
    """

    session_id: str
    repo_dir: str
    services: dict[str, ServiceInfo] = field(default_factory=dict)

    def __post_init__(self) -> None:
        for name, port in PORTS.items():
            self.services[name] = ServiceInfo(name=name, port=port)

    def start_all_services(self) -> dict[str, ServiceInfo]:
        """Start all sandbox services."""
        logger.info(f"[{self.session_id}] Starting all services")

        self._start_vnc_stack()
        self._start_code_server()
        self._start_terminal()
        self._start_opencode()

        return self.services

    def stop_all_services(self) -> None:
        """Stop all running services."""
        logger.info(f"[{self.session_id}] Stopping all services")
        for service in self.services.values():
            if service.pid is not None:
                self._kill_process(service)

    def get_service_status(self) -> dict[str, dict]:
        """Get status of all services."""
        return {name: info.to_dict() for name, info in self.services.items()}

    def health_check(self) -> dict[str, bool]:
        """Check if all services are healthy."""
        results: dict[str, bool] = {}
        for name, service in self.services.items():
            if service.pid is None:
                results[name] = False
                continue
            results[name] = self._is_process_alive(service.pid)
        return results

    # --- Private service starters ---

    def _start_vnc_stack(self) -> None:
        """Start Xvfb + Fluxbox + x11vnc + websockify."""
        # Start virtual framebuffer
        xvfb_pid = self._spawn_process(
            "Xvfb :99 -screen 0 1920x1080x24",
            "xvfb",
        )
        if xvfb_pid:
            time.sleep(1)  # Wait for display to be ready

        # Start window manager
        self._spawn_process("fluxbox", "fluxbox")
        time.sleep(0.5)

        # Start VNC server
        vnc_pid = self._spawn_process(
            "x11vnc -display :99 -forever -shared -rfbport 5900 "
            "-ncache 10 -ncache_cr -wait 20 -defer 20 -noxdamage",
            "vnc",
        )
        self.services["vnc"].pid = vnc_pid
        self.services["vnc"].status = (
            ServiceStatus.RUNNING if vnc_pid else ServiceStatus.FAILED
        )

        # Start websockify for web-based VNC access
        ws_pid = self._spawn_process(
            "websockify --web /usr/share/novnc 6080 localhost:5900",
            "websockify",
        )
        self.services["websockify"].pid = ws_pid
        self.services["websockify"].status = (
            ServiceStatus.RUNNING if ws_pid else ServiceStatus.FAILED
        )

    def _start_code_server(self) -> None:
        """Start code-server (VS Code in browser)."""
        pid = self._spawn_process(
            f"code-server --bind-addr 0.0.0.0:{PORTS['vscode']} "
            f"--auth none --disable-telemetry {self.repo_dir}",
            "vscode",
        )
        self.services["vscode"].pid = pid
        self.services["vscode"].status = (
            ServiceStatus.RUNNING if pid else ServiceStatus.FAILED
        )

    def _start_terminal(self) -> None:
        """Start ttyd web terminal."""
        pid = self._spawn_process(
            f"ttyd --port {PORTS['terminal']} --writable bash",
            "terminal",
        )
        self.services["terminal"].pid = pid
        self.services["terminal"].status = (
            ServiceStatus.RUNNING if pid else ServiceStatus.FAILED
        )

    def _start_opencode(self) -> None:
        """Start the OpenCode agent server."""
        pid = self._spawn_process(
            f"opencode serve --port {PORTS['opencode']} --dir {self.repo_dir}",
            "opencode",
        )
        self.services["opencode"].pid = pid
        self.services["opencode"].status = (
            ServiceStatus.RUNNING if pid else ServiceStatus.FAILED
        )

    def start_dev_server(self, command: str = "npm run dev") -> None:
        """Start the project dev server (optional, depends on project type)."""
        pid = self._spawn_process(
            f"cd {self.repo_dir} && {command}",
            "dev_server",
        )
        self.services["dev_server"].pid = pid
        self.services["dev_server"].status = (
            ServiceStatus.RUNNING if pid else ServiceStatus.FAILED
        )

    # --- Process management helpers ---

    def _spawn_process(self, command: str, label: str) -> Optional[int]:
        """Spawn a background process and return its PID."""
        logger.info(f"[{self.session_id}] Starting {label}: {command}")
        try:
            proc = subprocess.Popen(
                command,
                shell=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
            logger.info(f"[{self.session_id}] {label} started (PID {proc.pid})")
            return proc.pid
        except Exception as e:
            logger.error(f"[{self.session_id}] Failed to start {label}: {e}")
            return None

    def _kill_process(self, service: ServiceInfo) -> None:
        """Kill a service process."""
        if service.pid is None:
            return
        try:
            subprocess.run(
                ["kill", "-TERM", str(service.pid)],
                capture_output=True,
                timeout=5,
            )
            service.status = ServiceStatus.STOPPED
            service.pid = None
            logger.info(f"[{self.session_id}] Stopped {service.name}")
        except Exception as e:
            logger.warning(
                f"[{self.session_id}] Failed to stop {service.name}: {e}"
            )
            # Force kill
            try:
                subprocess.run(
                    ["kill", "-9", str(service.pid)],
                    capture_output=True,
                    timeout=5,
                )
            except Exception:
                pass
            service.status = ServiceStatus.FAILED

    @staticmethod
    def _is_process_alive(pid: int) -> bool:
        """Check if a process is still running."""
        try:
            result = subprocess.run(
                ["kill", "-0", str(pid)],
                capture_output=True,
            )
            return result.returncode == 0
        except Exception:
            return False
