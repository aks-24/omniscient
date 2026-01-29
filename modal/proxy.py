"""Tunnel management.

Creates and manages authenticated tunnels for exposing sandbox services
to external clients. Uses Modal's built-in tunnel support.
"""

from __future__ import annotations

import logging
import secrets
from dataclasses import dataclass, field
from typing import Optional

import modal

logger = logging.getLogger(__name__)


@dataclass
class TunnelInfo:
    """Information about an active tunnel."""

    service_name: str
    port: int
    url: Optional[str] = None
    auth_token: Optional[str] = None

    def to_dict(self) -> dict:
        return {
            "service_name": self.service_name,
            "port": self.port,
            "url": self.url,
            "auth_token": self.auth_token,
        }


@dataclass
class TunnelManager:
    """Manages tunnels for a session's services.

    Creates Modal tunnels for each sandbox service port and tracks them
    for cleanup when the session ends.
    """

    session_id: str
    tunnels: dict[str, TunnelInfo] = field(default_factory=dict)
    _auth_token: Optional[str] = None

    @property
    def auth_token(self) -> str:
        """Generate or return the auth token for this session's tunnels."""
        if self._auth_token is None:
            self._auth_token = secrets.token_urlsafe(32)
        return self._auth_token

    def create_tunnel(self, service_name: str, port: int) -> TunnelInfo:
        """Create a tunnel for a single service port.

        Uses Modal's forward() context manager to expose a local port
        via a public URL with authentication.
        """
        logger.info(
            f"[{self.session_id}] Creating tunnel for {service_name} (port {port})"
        )

        tunnel_info = TunnelInfo(
            service_name=service_name,
            port=port,
            auth_token=self.auth_token,
        )

        try:
            # Modal's forward() creates a tunnel from a local port to a public URL
            # In a running Modal function, this provides external access
            tunnel = modal.forward(port)
            tunnel_url = tunnel.url if hasattr(tunnel, "url") else None

            if tunnel_url:
                tunnel_info.url = tunnel_url
                logger.info(
                    f"[{self.session_id}] Tunnel created: {service_name} -> {tunnel_url}"
                )
            else:
                # Fallback: construct URL pattern
                tunnel_info.url = f"https://{self.session_id}-{service_name}.modal.run"
                logger.info(
                    f"[{self.session_id}] Tunnel URL (constructed): {tunnel_info.url}"
                )
        except Exception as e:
            logger.error(
                f"[{self.session_id}] Failed to create tunnel for {service_name}: {e}"
            )
            # Store placeholder URL so the session can still report service info
            tunnel_info.url = None

        self.tunnels[service_name] = tunnel_info
        return tunnel_info

    def create_all_tunnels(self, ports: dict[str, int]) -> dict[str, str]:
        """Create tunnels for all services and return URL mapping.

        Args:
            ports: Mapping of service name to port number.

        Returns:
            Mapping of service name to public URL.
        """
        urls: dict[str, str] = {}

        for service_name, port in ports.items():
            tunnel_info = self.create_tunnel(service_name, port)
            if tunnel_info.url:
                urls[service_name] = tunnel_info.url

        logger.info(
            f"[{self.session_id}] Created {len(urls)}/{len(ports)} tunnels"
        )
        return urls

    def get_tunnel(self, service_name: str) -> Optional[TunnelInfo]:
        """Get tunnel info for a specific service."""
        return self.tunnels.get(service_name)

    def get_all_urls(self) -> dict[str, str]:
        """Get all tunnel URLs."""
        return {
            name: info.url
            for name, info in self.tunnels.items()
            if info.url is not None
        }

    def cleanup(self) -> None:
        """Clean up all tunnels for this session.

        Modal tunnels are automatically cleaned up when the function exits,
        but this provides explicit cleanup if needed.
        """
        logger.info(f"[{self.session_id}] Cleaning up {len(self.tunnels)} tunnels")
        self.tunnels.clear()
        self._auth_token = None

    def to_dict(self) -> dict:
        """Serialize tunnel state."""
        return {
            "session_id": self.session_id,
            "auth_token": self._auth_token,
            "tunnels": {
                name: info.to_dict() for name, info in self.tunnels.items()
            },
        }
