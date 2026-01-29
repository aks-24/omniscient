"""Image building and snapshotting.

Cron job that pre-builds repository snapshots every 30 minutes
for fast session startup. Clones repos, installs dependencies,
runs builds, and saves filesystem snapshots.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

import modal

from .images.base import app, base_image

logger = logging.getLogger(__name__)

# Volume for persisting snapshot metadata
snapshot_volume = modal.Volume.from_name("inspect-snapshots", create_if_missing=True)

# Dict for storing snapshot state
snapshot_dict = modal.Dict.from_name("inspect-snapshot-meta", create_if_missing=True)


@dataclass
class SnapshotMetadata:
    """Metadata for a repository snapshot."""

    repo: str
    commit_hash: str
    branch: str
    timestamp: str
    snapshot_id: str
    dependencies_installed: bool = False
    build_successful: bool = False
    errors: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "repo": self.repo,
            "commit_hash": self.commit_hash,
            "branch": self.branch,
            "timestamp": self.timestamp,
            "snapshot_id": self.snapshot_id,
            "dependencies_installed": self.dependencies_installed,
            "build_successful": self.build_successful,
            "errors": self.errors,
        }


@dataclass
class RepoConfig:
    """Configuration for a repository to snapshot."""

    owner: str
    name: str
    branch: str = "main"
    install_command: Optional[str] = None
    build_command: Optional[str] = None
    image_type: str = "webapp"  # "webapp" or "core"

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"


def _get_github_app_token() -> str:
    """Get a GitHub App installation token for cloning."""
    # In production, this would generate a JWT from the app private key
    # and exchange it for an installation token
    app_id = os.environ.get("GITHUB_APP_ID", "")
    private_key = os.environ.get("GITHUB_APP_PRIVATE_KEY", "")

    if not app_id or not private_key:
        raise ValueError(
            "GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY must be set"
        )

    # TODO: Implement JWT generation and token exchange
    # For now, fall back to personal access token
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token:
        raise ValueError("No GitHub token available")
    return token


def _run_command(
    cmd: str,
    cwd: str,
    timeout: int = 300,
) -> tuple[bool, str]:
    """Run a shell command and return (success, output)."""
    logger.info(f"Running: {cmd} (cwd={cwd})")
    try:
        result = subprocess.run(
            cmd,
            shell=True,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        output = result.stdout + result.stderr
        if result.returncode != 0:
            logger.warning(f"Command failed (exit {result.returncode}): {output[-500:]}")
            return False, output
        return True, output
    except subprocess.TimeoutExpired:
        logger.error(f"Command timed out after {timeout}s: {cmd}")
        return False, f"Timeout after {timeout}s"
    except Exception as e:
        logger.error(f"Command error: {e}")
        return False, str(e)


def _clone_repo(repo_config: RepoConfig, token: str, work_dir: str) -> tuple[bool, str]:
    """Clone a repository using the GitHub token."""
    repo_url = f"https://x-access-token:{token}@github.com/{repo_config.full_name}.git"
    clone_dir = os.path.join(work_dir, repo_config.name)

    success, output = _run_command(
        f"git clone --depth 1 --branch {repo_config.branch} {repo_url} {clone_dir}",
        cwd=work_dir,
        timeout=120,
    )
    return success, clone_dir if success else output


def _get_commit_hash(repo_dir: str) -> str:
    """Get the current commit hash of the cloned repo."""
    success, output = _run_command("git rev-parse HEAD", cwd=repo_dir)
    return output.strip() if success else "unknown"


def _detect_and_install_deps(repo_dir: str, repo_config: RepoConfig) -> tuple[bool, list[str]]:
    """Detect and install project dependencies."""
    errors: list[str] = []

    # Use explicit install command if provided
    if repo_config.install_command:
        success, output = _run_command(repo_config.install_command, cwd=repo_dir)
        if not success:
            errors.append(f"Install command failed: {output[-200:]}")
        return success, errors

    # Auto-detect based on project files
    has_package_json = os.path.exists(os.path.join(repo_dir, "package.json"))
    has_requirements = os.path.exists(os.path.join(repo_dir, "requirements.txt"))
    has_pyproject = os.path.exists(os.path.join(repo_dir, "pyproject.toml"))
    has_pnpm_lock = os.path.exists(os.path.join(repo_dir, "pnpm-lock.yaml"))
    has_yarn_lock = os.path.exists(os.path.join(repo_dir, "yarn.lock"))

    all_success = True

    if has_package_json:
        if has_pnpm_lock:
            cmd = "pnpm install --frozen-lockfile"
        elif has_yarn_lock:
            cmd = "yarn install --frozen-lockfile"
        else:
            cmd = "npm ci || npm install"

        success, output = _run_command(cmd, cwd=repo_dir, timeout=300)
        if not success:
            errors.append(f"Node deps failed: {output[-200:]}")
            all_success = False

    if has_requirements:
        success, output = _run_command(
            "pip install -r requirements.txt", cwd=repo_dir, timeout=300
        )
        if not success:
            errors.append(f"Python deps failed: {output[-200:]}")
            all_success = False

    if has_pyproject and not has_requirements:
        success, output = _run_command(
            "pip install -e '.[dev]' || pip install -e .", cwd=repo_dir, timeout=300
        )
        if not success:
            errors.append(f"Python deps failed: {output[-200:]}")
            all_success = False

    return all_success, errors


def _run_build(repo_dir: str, repo_config: RepoConfig) -> tuple[bool, list[str]]:
    """Run build commands for the repository."""
    errors: list[str] = []

    if repo_config.build_command:
        success, output = _run_command(
            repo_config.build_command, cwd=repo_dir, timeout=300
        )
        if not success:
            errors.append(f"Build failed: {output[-200:]}")
        return success, errors

    # Auto-detect build command from package.json
    package_json_path = os.path.join(repo_dir, "package.json")
    if os.path.exists(package_json_path):
        with open(package_json_path) as f:
            pkg = json.load(f)
        scripts = pkg.get("scripts", {})
        if "build" in scripts:
            success, output = _run_command("npm run build", cwd=repo_dir, timeout=300)
            if not success:
                errors.append(f"Build failed: {output[-200:]}")
                return False, errors

    return True, errors


@app.function(
    image=base_image,
    volumes={"/snapshots": snapshot_volume},
    secrets=[modal.Secret.from_name("inspect-github")],
    timeout=1800,  # 30 min max
    schedule=modal.Period(minutes=30),
)
def build_snapshots() -> list[dict]:
    """Cron job: build snapshots for all configured repositories.

    Runs every 30 minutes to ensure fresh snapshots are available
    for fast session startup.
    """
    # Load repo configs from volume or environment
    configs = _load_repo_configs()
    results = []

    for config in configs:
        logger.info(f"Building snapshot for {config.full_name}")
        try:
            metadata = _build_single_snapshot(config)
            results.append(metadata.to_dict())
            # Store metadata for lookup
            snapshot_dict[config.full_name] = metadata.to_dict()
        except Exception as e:
            logger.error(f"Failed to snapshot {config.full_name}: {e}")
            results.append({
                "repo": config.full_name,
                "error": str(e),
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })

    return results


@app.function(
    image=base_image,
    volumes={"/snapshots": snapshot_volume},
    secrets=[modal.Secret.from_name("inspect-github")],
    timeout=1800,
)
def build_snapshot(
    owner: str,
    name: str,
    branch: str = "main",
    install_command: Optional[str] = None,
    build_command: Optional[str] = None,
) -> dict:
    """Build a snapshot for a single repository on demand."""
    config = RepoConfig(
        owner=owner,
        name=name,
        branch=branch,
        install_command=install_command,
        build_command=build_command,
    )
    metadata = _build_single_snapshot(config)
    snapshot_dict[config.full_name] = metadata.to_dict()
    return metadata.to_dict()


def _build_single_snapshot(config: RepoConfig) -> SnapshotMetadata:
    """Build a snapshot for a single repository."""
    work_dir = "/tmp/snapshot-workspace"
    os.makedirs(work_dir, exist_ok=True)

    token = _get_github_app_token()
    now = datetime.now(timezone.utc)
    snapshot_id = f"{config.name}-{now.strftime('%Y%m%d-%H%M%S')}"

    # Clone
    success, clone_result = _clone_repo(config, token, work_dir)
    if not success:
        return SnapshotMetadata(
            repo=config.full_name,
            commit_hash="unknown",
            branch=config.branch,
            timestamp=now.isoformat(),
            snapshot_id=snapshot_id,
            errors=[f"Clone failed: {clone_result}"],
        )

    repo_dir = clone_result
    commit_hash = _get_commit_hash(repo_dir)

    # Install dependencies
    deps_ok, deps_errors = _detect_and_install_deps(repo_dir, config)

    # Run build
    build_ok, build_errors = _run_build(repo_dir, config)

    # Save snapshot to volume
    snapshot_path = f"/snapshots/{snapshot_id}"
    _run_command(f"cp -a {repo_dir} {snapshot_path}", cwd=work_dir)
    snapshot_volume.commit()

    metadata = SnapshotMetadata(
        repo=config.full_name,
        commit_hash=commit_hash,
        branch=config.branch,
        timestamp=now.isoformat(),
        snapshot_id=snapshot_id,
        dependencies_installed=deps_ok,
        build_successful=build_ok,
        errors=deps_errors + build_errors,
    )

    logger.info(
        f"Snapshot complete: {snapshot_id} "
        f"(deps={'ok' if deps_ok else 'failed'}, "
        f"build={'ok' if build_ok else 'failed'})"
    )
    return metadata


def _load_repo_configs() -> list[RepoConfig]:
    """Load repository configurations.

    In production, this would read from a database or config file.
    For now, reads from environment or a JSON config on the volume.
    """
    config_path = "/snapshots/repo-configs.json"
    if os.path.exists(config_path):
        with open(config_path) as f:
            raw = json.load(f)
        return [RepoConfig(**c) for c in raw]

    # Fallback: read from environment
    repos_json = os.environ.get("INSPECT_REPOS", "[]")
    raw = json.loads(repos_json)
    return [RepoConfig(**c) for c in raw]


@app.function(image=base_image, timeout=30)
def get_latest_snapshot(repo: str) -> Optional[dict]:
    """Get the latest snapshot metadata for a repository."""
    try:
        return snapshot_dict[repo]
    except KeyError:
        return None
