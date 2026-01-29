"""Web application image — extends base with web app tooling.

Adds frameworks and tools commonly needed for React/Next.js web apps:
yarn, pnpm, playwright, and browser testing dependencies.
"""

from .base import base_image

# Web app image extends base with frontend-specific tooling
webapp_image = (
    base_image
    # Install additional package managers
    .run_commands(
        "npm install -g yarn pnpm",
    )
    # Install common global dev tools
    .run_commands(
        "npm install -g typescript ts-node eslint prettier",
    )
    # Install Playwright for browser testing
    .run_commands(
        "npx playwright install --with-deps chromium",
    )
    .env({
        "PLAYWRIGHT_BROWSERS_PATH": "/root/.cache/ms-playwright",
    })
)
