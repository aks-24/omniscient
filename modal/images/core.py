"""Core library image — extends base with core library tooling.

Adds tools for backend/library development: Python packaging tools,
testing frameworks, and database clients.
"""

from .base import base_image

# Core library image extends base with backend-specific tooling
core_image = (
    base_image
    # Python packaging and testing tools
    .pip_install(
        "pytest>=8.0.0",
        "pytest-asyncio>=0.23.0",
        "ruff>=0.4.0",
        "mypy>=1.10.0",
        "build>=1.2.0",
        "twine>=5.0.0",
    )
    # Database clients (commonly needed for backend work)
    .apt_install(
        "postgresql-client",
        "redis-tools",
    )
    .pip_install(
        "psycopg2-binary>=2.9.0",
        "redis>=5.0.0",
    )
)
