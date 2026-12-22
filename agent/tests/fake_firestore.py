"""An in-memory stand-in for the parts of Firestore the agent uses."""

from __future__ import annotations

import threading
import time
from types import SimpleNamespace
from typing import Any

from firebase_admin import firestore


class Snapshot:
    def __init__(self, ref: Document):
        self.reference, self.id = ref, ref.id
        self.exists = ref.data is not None
        self._data = dict(ref.data or {})

    def to_dict(self):
        return dict(self._data) if self.exists else None


class Document:
    def __init__(self, db: FakeFirestore, doc_id: str):
        self.db, self.id = db, doc_id
        self.data: dict[str, Any] | None = None
        self.history: list[dict[str, Any]] = []
        self.watchers: list[Any] = []
        self._collections: dict[str, Collection] = {}

    def collection(self, name: str) -> Collection:
        return self._collections.setdefault(name, Collection(self.db))

    def get(self) -> Snapshot:
        self.db.request()
        return Snapshot(self)

    def set(self, data: dict[str, Any], merge: bool = False) -> bool:
        self.db.request()
        return self._write({**(self.data or {}), **data} if merge else data, data)

    def update(self, data: dict[str, Any]) -> bool:
        self.db.request()
        if self.data is None:
            raise KeyError("No document to update")
        return self._write({**self.data, **data}, data)

    def _write(self, merged: dict[str, Any], change: dict[str, Any]) -> bool:
        self.data = {
            k: time.time() if v is firestore.SERVER_TIMESTAMP else v
            for k, v in merged.items()
            if v is not firestore.DELETE_FIELD
        }
        self.history.append(change)
        for watcher in list(self.watchers):
            watcher([Snapshot(self)], [], None)
        return True

    def on_snapshot(self, callback: Any) -> Any:
        self.watchers.append(callback)
        callback([Snapshot(self)], [], None)
        return SimpleNamespace(is_active=True, unsubscribe=lambda: self.watchers.remove(callback))

    def wait_for(self, check: Any, timeout: float = 10) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.data and check(self.data):
                return self.data
            time.sleep(0.02)
        raise AssertionError(f"Timed out waiting for {self.id}: {self.data}")


class Query:
    def __init__(self, collection: Collection, status: str):
        self.collection, self.status = collection, status

    def limit(self, _count: int) -> Query:
        return self

    def get(self) -> list[Snapshot]:
        self.collection.db.request()
        return [Snapshot(d) for d in self.collection.docs.values() if d.data and d.data["status"] == self.status]

    def on_snapshot(self, _callback: Any) -> Any:
        """Never fires, so commands arrive by polling."""
        self.collection.db.request()
        return SimpleNamespace(is_active=self.collection.db.listeners_work, unsubscribe=lambda: None)


class Collection:
    def __init__(self, db: FakeFirestore):
        self.db = db
        self.docs: dict[str, Document] = {}

    def document(self, doc_id: str) -> Document:
        return self.docs.setdefault(doc_id, Document(self.db, doc_id))

    def where(self, filter: Any) -> Query:
        return Query(self, filter.value)


class FakeFirestore:
    def __init__(self) -> None:
        self._collections: dict[str, Collection] = {}
        self.offline = threading.Event()
        self.listeners_work = False
        self.requests = 0

    def request(self) -> None:
        self.requests += 1
        if self.offline.is_set():
            raise ConnectionError("offline")

    def collection(self, name: str) -> Collection:
        return self._collections.setdefault(name, Collection(self))

    def batch(self) -> Any:
        writes: list[Any] = []
        return SimpleNamespace(
            update=lambda ref, data: writes.append((ref, data)),
            commit=lambda: [ref.update(data) for ref, data in writes],
        )
