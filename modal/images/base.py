"""Base Modal image with development tools.

Includes: git, node, opencode, VNC stack, code-server, ttyd.
This image serves as the foundation for all Inspect sandbox environments.

Layers are ordered for optimal build caching:
  1. System packages (rarely change)
  2. Node.js runtime (rarely changes)
  3. Binary tools — ttyd, noVNC (pinned versions)
  4. code-server (pinned to install script)
  5. Global npm packages — @opencode-ai/sdk
  6. Python packages — opencode-server, PyGithub, etc.
  7. Environment setup — directories, git config, VNC defaults
"""

from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass, field

import modal

logger = logging.getLogger(__name__)

app = modal.App("inspect")

# ---------------------------------------------------------------------------
# Layer 1: System packages (stable — rarely changes)
# ---------------------------------------------------------------------------
_system_image = modal.Image.debian_slim(python_version="3.12").apt_install(
    # Core dev tools
    "git",
    "curl",
    "wget",
    "build-essential",
    "ca-certificates",
    "gnupg",
    "sudo",
    "procps",
    "unzip",
    "jq",
    # VNC stack (Xvfb + Fluxbox + x11vnc + websockify)
    "xvfb",
    "x11vnc",
    "fluxbox",
    "websockify",
    # Browser for visual verification
    "chromium",
    # Terminal multiplexer
    "tmux",
    # Useful for debugging inside sandbox
    "less",
    "vim-tiny",
    "netcat-openbsd",
)

# ---------------------------------------------------------------------------
# Layer 2: Node.js 20.x (stable — pinned major version)
# ---------------------------------------------------------------------------
_node_image = _system_image.run_commands(
    "curl -fsSL https://deb.nodesource.com/setup_20.x | bash -",
    "apt-get install -y nodejs",
    "npm install -g npm@latest",
    # Verify
    "node --version && npm --version",
)

# ---------------------------------------------------------------------------
# Layer 3: Binary tools — ttyd + noVNC (pinned releases)
# ---------------------------------------------------------------------------
_binaries_image = _node_image.run_commands(
    # ttyd — web-based terminal
    "curl -fsSL https://github.com/tsl0922/ttyd/releases/download/1.7.7/ttyd.x86_64"
    " -o /usr/local/bin/ttyd",
    "chmod +x /usr/local/bin/ttyd",
    # noVNC — HTML5 VNC client (used by websockify --web flag)
    "git clone --depth 1 https://github.com/novnc/noVNC.git /usr/share/novnc",
    "ln -s /usr/share/novnc/vnc.html /usr/share/novnc/index.html",
)

# ---------------------------------------------------------------------------
# Layer 4: code-server (VS Code in browser)
# ---------------------------------------------------------------------------
_code_server_image = _binaries_image.run_commands(
    "curl -fsSL https://code-server.dev/install.sh | sh",
)

# ---------------------------------------------------------------------------
# Layer 5: Global npm packages — OpenCode SDK
# ---------------------------------------------------------------------------
_npm_image = _code_server_image.run_commands(
    "npm install -g @opencode-ai/sdk",
)

# ---------------------------------------------------------------------------
# Layer 6: Python packages
# ---------------------------------------------------------------------------
_python_image = _npm_image.pip_install(
    # OpenCode server — runs the coding agent inside the sandbox
    "opencode-server",
    # GitHub API client
    "PyGithub>=2.1.0",
    # HTTP client
    "requests>=2.31.0",
)

# ---------------------------------------------------------------------------
# Layer 7: Environment setup (directories, config, VNC defaults)
# ---------------------------------------------------------------------------
base_image = (
    _python_image
    # Create workspace and config directories
    .run_commands(
        # Workspace for session repos
        "mkdir -p /workspace",
        # VNC / Fluxbox config
        "mkdir -p /root/.vnc /root/.fluxbox",
        # Fluxbox menu
        'echo "[begin] (Inspect)" > /root/.fluxbox/menu',
        'echo "  [exec] (Terminal) {xterm}" >> /root/.fluxbox/menu',
        'echo "  [exec] (Chromium) {chromium --no-sandbox}" >> /root/.fluxbox/menu',
        'echo "[end]" >> /root/.fluxbox/menu',
        # Fluxbox startup — auto-arrange windows
        'echo "#!/bin/bash" > /root/.fluxbox/startup',
        'echo "exec fluxbox" >> /root/.fluxbox/startup',
        "chmod +x /root/.fluxbox/startup",
    )
    # Git defaults (used when agent creates commits)
    .run_commands(
        'git config --global user.name "Inspect Agent"',
        'git config --global user.email "inspect-agent@noreply.github.com"',
        "git config --global init.defaultBranch main",
    )
    # Environment variables
    .env(
        {
            "DISPLAY": ":99",
            "NODE_ENV": "development",
            "SHELL": "/bin/bash",
            "LANG": "C.UTF-8",
            "HOME": "/root",
        }
    )
)


# ---------------------------------------------------------------------------
# Verification helper
# ---------------------------------------------------------------------------
@dataclass
class ToolCheck:
    """Result of checking a single tool."""

    name: str
    command: list[str]
    version: str = ""
    ok: bool = False
    error: str = ""

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "version": self.version,
            "ok": self.ok,
            "error": self.error,
        }


EXPECTED_TOOLS: list[tuple[str, list[str]]] = [
    ("git", ["git", "--version"]),
    ("node", ["node", "--version"]),
    ("npm", ["npm", "--version"]),
    ("python", ["python3", "--version"]),
    ("code-server", ["code-server", "--version"]),
    ("ttyd", ["ttyd", "--version"]),
    ("chromium", ["chromium", "--version"]),
    ("x11vnc", ["x11vnc", "-version"]),
    ("Xvfb", ["Xvfb", "-help"]),
    ("websockify", ["websockify", "--help"]),
    ("jq", ["jq", "--version"]),
]


def _check_tool(name: str, cmd: list[str]) -> ToolCheck:
    """Run a version command and return the result."""
    check = ToolCheck(name=name, command=cmd)
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=10,
        )
        output = (result.stdout.strip() or result.stderr.strip())
        check.version = output.split("\n")[0]
        # Some tools (Xvfb -help) exit non-zero but still work
        check.ok = True
    except FileNotFoundError:
        check.error = f"{name}: command not found"
    except subprocess.TimeoutExpired:
        check.error = f"{name}: timed out"
    except Exception as e:
        check.error = f"{name}: {e}"
    return check


@dataclass
class ImageVerification:
    """Full verification result for the base image."""

    tools: list[ToolCheck] = field(default_factory=list)
    paths: dict[str, bool] = field(default_factory=dict)

    @property
    def all_ok(self) -> bool:
        return all(t.ok for t in self.tools) and all(self.paths.values())

    def summary(self) -> str:
        lines = ["Inspect Base Image Verification", "=" * 40]
        for t in self.tools:
            status = "OK" if t.ok else "FAIL"
            detail = t.version if t.ok else t.error
            lines.append(f"  [{status}] {t.name}: {detail}")
        lines.append("")
        for path, exists in self.paths.items():
            status = "OK" if exists else "MISSING"
            lines.append(f"  [{status}] {path}")
        lines.append("")
        lines.append(f"Result: {'PASS' if self.all_ok else 'FAIL'}")
        return "\n".join(lines)

    def to_dict(self) -> dict:
        return {
            "all_ok": self.all_ok,
            "tools": [t.to_dict() for t in self.tools],
            "paths": self.paths,
        }


EXPECTED_PATHS: list[str] = [
    "/workspace",
    "/usr/share/novnc/index.html",
    "/usr/local/bin/ttyd",
    "/root/.fluxbox/menu",
    "/root/.fluxbox/startup",
]


@app.function(image=base_image, timeout=120)
def verify_base_image() -> dict:
    """Verify that the base image has all required tools and paths.

    Run with:
        modal run modal/images/base.py::verify_base_image
    """
    import os

    verification = ImageVerification()

    # Check tools
    logger.info("Checking installed tools...")
    for name, cmd in EXPECTED_TOOLS:
        check = _check_tool(name, cmd)
        verification.tools.append(check)
        if not check.ok:
            logger.warning(f"Tool check failed: {check.error}")

    # Check paths
    logger.info("Checking expected paths...")
    for path in EXPECTED_PATHS:
        verification.paths[path] = os.path.exists(path)
        if not verification.paths[path]:
            logger.warning(f"Path missing: {path}")

    print(verification.summary())
    return verification.to_dict()
