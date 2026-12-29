"""Local-first JSON project workspace persistence on disk."""

from __future__ import annotations

import json
import logging
import re
import shutil
import threading
import time
import uuid
from pathlib import Path
from typing import List, Optional

from core.config import PROJECTS_DIR, TEMP_DIR, ensure_workspace_dirs
from models.schemas import ProjectState, ProjectSummary

logger = logging.getLogger("omnicut.projects")


def _safe_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", raw)
    return cleaned[:48] or uuid.uuid4().hex[:12]


class ProjectService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()

    def _project_file(self, project_id: str) -> Path:
        pid = _safe_id(project_id)
        folder = PROJECTS_DIR / pid
        folder.mkdir(parents=True, exist_ok=True)
        return folder / "project.json"

    def save_project(self, project: ProjectState) -> ProjectState:
        with self._lock:
            pid = _safe_id(project.id) if project.id else uuid.uuid4().hex[:12]
            project.id = pid
            project.updated_at = time.time()

            target = self._project_file(pid)
            tmp = TEMP_DIR / f"proj_{uuid.uuid4().hex[:8]}.json"
            tmp.write_text(project.model_dump_json(indent=2), encoding="utf-8")
            tmp.replace(target)
            return project

    def load_project(self, project_id: str) -> Optional[ProjectState]:
        with self._lock:
            pid = _safe_id(project_id)
            target = PROJECTS_DIR / pid / "project.json"
            if not target.is_file():
                return None
            try:
                raw = json.loads(target.read_text(encoding="utf-8"))
                return ProjectState(**raw)
            except Exception as exc:
                logger.warning("Failed to read project %s: %s", pid, exc)
                return None

    def list_projects(self) -> List[ProjectSummary]:
        with self._lock:
            summaries: List[ProjectSummary] = []
            if not PROJECTS_DIR.is_dir():
                return summaries

            for folder in PROJECTS_DIR.iterdir():
                if not folder.is_dir():
                    continue
                pfile = folder / "project.json"
                if not pfile.is_file():
                    continue
                try:
                    raw = json.loads(pfile.read_text(encoding="utf-8"))
                    state = ProjectState(**raw)
                    summaries.append(
                        ProjectSummary(
                            id=state.id,
                            name=state.name,
                            aspect_ratio=state.aspect_ratio,
                            clip_count=len(state.clips),
                            updated_at=state.updated_at,
                        )
                    )
                except Exception:
                    continue

            return sorted(summaries, key=lambda s: s.updated_at, reverse=True)

    def delete_project(self, project_id: str) -> bool:
        with self._lock:
            pid = _safe_id(project_id)
            folder = PROJECTS_DIR / pid
            if not folder.is_dir():
                return False
            shutil.rmtree(folder, ignore_errors=True)
            return True


project_service = ProjectService()
