"""Session orchestration.

Manages spawning, restoring, syncing, and terminating coding sessions.
Each session is a long-running Modal function that hosts a Sandbox.
"""

from __future__ import annotations

import logging
import os
import subprocess
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

import modal

from .images.base import app, base_image
from .proxy import TunnelManager
from .sandbox import PORTS, Sandbox
from .snapshot import get_latest_snapshot, snapshot_volume

logger = logging.getLogger(__name__)

# Volume for persisting session state between restores
session_volume = modal.Volume.from_name("inspect-sessions", create_if_missing=True)

# Dict for tracking active sessions
session_dict = modal.Dict.from_name("inspect-active-sessions", create_if_missing=True)


@dataclass
class SessionConfig:
    """Configuration for a new session."""

    session_id: str
    repo: str
    author: str
    branch: str = "main"
    timeout: int = 3600
    dev_server_command: Optional[str] = None


@dataclass
class SessionState:
    """Runtime state of an active session."""

    session_id: str
    repo: str
    author: str
    status: str = "spawning"  # spawning, ready, working, idle, failed, terminated
    created_at: str = ""
    urls: dict[str, str] = field(default_factory=dict)
    snapshot_id: Optional[str] = None
    commit_hash: Optional[str] = None

    def __post_init__(self) -> None:
        if not self.created_at:
            self.created_at = datetime.now(timezone.utc).isoformat()

    def to_dict(self) -> dict:
        return {
            "session_id": self.session_id,
            "repo": self.repo,
            "author": self.author,
            "status": self.status,
            "created_at": self.created_at,
            "urls": self.urls,
            "snapshot_id": self.snapshot_id,
            "commit_hash": self.commit_hash,
        }


def _sync_repository(repo_dir: str, token: str, repo: str, branch: str) -> bool:
    """Sync repository to latest remote state.

    Only fetches changes from the last 30 minutes (since snapshots
    are built every 30 min, only a delta sync is needed).
    """
    logger.info(f"Syncing repository {repo} (branch: {branch})")
    try:
        # Fetch latest changes
        repo_url = f"https://x-access-token:{token}@github.com/{repo}.git"
        subprocess.run(
            ["git", "remote", "set-url", "origin", repo_url],
            cwd=repo_dir,
            capture_output=True,
            check=True,
        )
        subprocess.run(
            ["git", "fetch", "origin", branch, "--depth", "10"],
            cwd=repo_dir,
            capture_output=True,
            timeout=60,
            check=True,
        )
        # Reset to remote state (fast, only applies delta)
        subprocess.run(
            ["git", "reset", "--hard", f"origin/{branch}"],
            cwd=repo_dir,
            capture_output=True,
            check=True,
        )
        logger.info(f"Repository synced successfully")
        return True
    except subprocess.CalledProcessError as e:
        logger.error(f"Sync failed: {e.stderr}")
        return False
    except Exception as e:
        logger.error(f"Sync error: {e}")
        return False


@app.function(
    image=base_image,
    volumes={
        "/snapshots": snapshot_volume,
        "/sessions": session_volume,
    },
    secrets=[modal.Secret.from_name("inspect-github")],
    timeout=3600,  # 1 hour max session
)
def spawn_session(
    session_id: str,
    repo: str,
    author: str,
    branch: str = "main",
    dev_server_command: Optional[str] = None,
) -> dict:
    """Spawn a new coding session.

    1. Look up latest snapshot for the repo
    2. Copy snapshot to working directory (or clone fresh)
    3. Sync to latest remote changes
    4. Start all sandbox services
    5. Create tunnels for external access
    6. Return session state with URLs
    """
    logger.info(f"Spawning session {session_id} for {repo} (author: {author})")
    start_time = time.time()

    state = SessionState(
        session_id=session_id,
        repo=repo,
        author=author,
    )

    # Step 1: Find latest snapshot
    snapshot = get_latest_snapshot.remote(repo)
    repo_dir = f"/workspace/{session_id}"
    os.makedirs(repo_dir, exist_ok=True)

    if snapshot and snapshot.get("snapshot_id"):
        # Restore from snapshot (fast path)
        snapshot_path = f"/snapshots/{snapshot['snapshot_id']}"
        if os.path.exists(snapshot_path):
            logger.info(f"Restoring from snapshot: {snapshot['snapshot_id']}")
            subprocess.run(
                f"cp -a {snapshot_path}/. {repo_dir}/",
                shell=True,
                check=True,
            )
            state.snapshot_id = snapshot["snapshot_id"]
            state.commit_hash = snapshot.get("commit_hash")
        else:
            logger.warning(f"Snapshot path not found, cloning fresh")
            _clone_fresh(repo, branch, repo_dir)
    else:
        # No snapshot available, clone fresh (slow path)
        logger.info("No snapshot found, cloning fresh")
        _clone_fresh(repo, branch, repo_dir)

    # Step 2: Sync to latest remote changes
    token = os.environ.get("GITHUB_TOKEN", "")
    if token:
        _sync_repository(repo_dir, token, repo, branch)

    # Step 3: Start sandbox services
    sandbox = Sandbox(session_id=session_id, repo_dir=repo_dir)
    sandbox.start_all_services()

    # Optionally start dev server
    if dev_server_command:
        sandbox.start_dev_server(dev_server_command)

    # Step 4: Create tunnels
    tunnel_manager = TunnelManager(session_id)
    urls = tunnel_manager.create_all_tunnels(PORTS)
    state.urls = urls

    # Step 5: Update state
    state.status = "ready"
    elapsed = time.time() - start_time
    logger.info(f"Session {session_id} ready in {elapsed:.1f}s")

    # Store state for lookup
    result = state.to_dict()
    result["spawn_time_seconds"] = round(elapsed, 1)
    session_dict[session_id] = result

    return result


@app.function(
    image=base_image,
    volumes={"/sessions": session_volume},
    timeout=60,
)
def restore_session(session_id: str) -> Optional[dict]:
    """Restore a previously saved session state."""
    try:
        return session_dict[session_id]
    except KeyError:
        logger.warning(f"Session {session_id} not found")
        return None


@app.function(
    image=base_image,
    timeout=60,
)
def terminate_session(session_id: str) -> dict:
    """Terminate a session and clean up resources."""
    logger.info(f"Terminating session {session_id}")

    try:
        state = session_dict.get(session_id)
        if state:
            state["status"] = "terminated"
            session_dict[session_id] = state
    except Exception as e:
        logger.error(f"Error updating session state: {e}")

    return {"session_id": session_id, "status": "terminated"}


@app.function(
    image=base_image,
    secrets=[modal.Secret.from_name("inspect-github")],
    timeout=120,
)
def sync_session(session_id: str, repo: str, branch: str = "main") -> dict:
    """Sync a running session's repository to latest remote."""
    repo_dir = f"/workspace/{session_id}"

    if not os.path.exists(repo_dir):
        return {"success": False, "error": "Session workspace not found"}

    token = os.environ.get("GITHUB_TOKEN", "")
    if not token:
        return {"success": False, "error": "No GitHub token"}

    success = _sync_repository(repo_dir, token, repo, branch)
    return {
        "success": success,
        "session_id": session_id,
        "repo": repo,
        "branch": branch,
    }


def _clone_fresh(repo: str, branch: str, repo_dir: str) -> None:
    """Clone a repository fresh when no snapshot is available."""
    token = os.environ.get("GITHUB_TOKEN", "")
    if token:
        repo_url = f"https://x-access-token:{token}@github.com/{repo}.git"
    else:
        repo_url = f"https://github.com/{repo}.git"

    subprocess.run(
        ["git", "clone", "--depth", "1", "--branch", branch, repo_url, repo_dir],
        capture_output=True,
        timeout=120,
        check=True,
    )

    # Install dependencies if package.json exists
    if os.path.exists(os.path.join(repo_dir, "package.json")):
        subprocess.run(
            "npm ci || npm install",
            shell=True,
            cwd=repo_dir,
            capture_output=True,
            timeout=300,
        )
