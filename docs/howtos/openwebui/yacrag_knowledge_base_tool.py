"""
title: yacRag knowledge base
description: Searches one yacRag knowledge base and returns the hits with source links.
version: 0.1.0
license: MIT
"""

# Open WebUI tool (Workspace -> Tools -> New tool). Paste this file, save it, then set
# the valves (gear icon): base URL, service key and the ID of the knowledge base.
# Guide: docs/howtos/openwebui.md

import re
from typing import Any, Awaitable, Callable, Optional

import aiohttp
from pydantic import BaseModel, Field

Emitter = Optional[Callable[[dict], Awaitable[None]]]
UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


class Tools:
    class Valves(BaseModel):
        base_url: str = Field(
            default="https://kb.example.de",
            description="Address of the yacRag API as Open WebUI reaches it, without /api",
        )
        public_url: str = Field(
            default="",
            description="Address people open in the browser, for the source links. Empty = base_url",
        )
        api_key: str = Field(
            default="",
            description="Service key kb_sk_... with scope search:read, bound to the knowledge base's workspace",
        )
        kb_id: str = Field(
            default="",
            description="ID of the knowledge base to search (UUID). Empty = everything the key may read",
        )
        use_oauth_token: bool = Field(
            default=False,
            description="Use the signed-in person's IdP token instead of the service key (Open WebUI login through the same Keycloak or Entra ID)",
        )
        limit: int = Field(default=8, ge=1, le=50, description="Hits per search")
        timeout_seconds: int = Field(default=30, ge=5, le=120)

    def __init__(self):
        self.valves = self.Valves()
        # The tool sends its own citations, one per hit.
        self.citation = False

    def _token(self, oauth_token: Optional[dict]) -> str:
        if self.valves.use_oauth_token and oauth_token and oauth_token.get("access_token"):
            return oauth_token["access_token"]
        if not self.valves.api_key:
            raise ValueError("No service key set in the tool's valves, and no IdP token available.")
        return self.valves.api_key

    async def _call(self, method: str, path: str, token: str, body: Optional[dict] = None) -> Any:
        url = self.valves.base_url.rstrip("/") + path
        headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
        timeout = aiohttp.ClientTimeout(total=self.valves.timeout_seconds)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.request(method, url, json=body, headers=headers) as res:
                if res.status >= 400:
                    text = (await res.text())[:300]
                    raise RuntimeError(f"yacRag answered {res.status}: {text}")
                return await res.json()

    async def search_knowledge_base(
        self,
        query: str,
        __event_emitter__: Emitter = None,
        __oauth_token__: Optional[dict] = None,
    ) -> str:
        """
        Search the company knowledge base. Use it for every question about internal topics,
        products, processes and documents before answering from your own knowledge.
        Cite the hits as [n] and list the sources at the end as [n] [Title](Link).
        :param query: A standalone search query in the language of the documents. It must make sense without the chat history, e.g. "travel expense rules for trips abroad" instead of "and abroad?".
        :return: Numbered hits with title, link, place and text.
        """
        await _status(__event_emitter__, f"Searching the knowledge base: {query}")
        body: dict = {"query": query, "limit": self.valves.limit}
        if self.valves.kb_id.strip():
            body["filters"] = {"kbIds": [self.valves.kb_id.strip()]}
        try:
            data = await self._call("POST", "/api/search", self._token(__oauth_token__), body)
        except Exception as e:  # shown to the model, which tells the person
            await _status(__event_emitter__, "Search failed", done=True)
            return f"Search failed: {e}"

        hits = data.get("hits", [])
        if not hits:
            await _status(__event_emitter__, "No hits", done=True)
            return f'No hits for "{query}". Search again with other terms or synonyms.'

        base = (self.valves.public_url or self.valves.base_url).rstrip("/")
        parts = [
            f'{len(hits)} hits for "{query}". Back statements with [n] and list the sources '
            "at the end as [n] [Title](Link). For the whole text call read_document with the document ID."
        ]
        for n, h in enumerate(hits, start=1):
            title = (h.get("title") or "").strip() or "Untitled"
            link = f"{base}/document/{h['documentId']}"
            text = (h.get("content") or h.get("snippet") or "").strip()
            where = " › ".join(h.get("position", {}).get("headingPath") or [])
            parts.append(
                "\n".join(
                    line
                    for line in [
                        f"## [{n}] [{title}]({link})",
                        where or None,
                        f"Date: {h['timestamp'][:10]}" if h.get("timestamp") else None,
                        f"Document ID: {h['documentId']}",
                        "",
                        text,
                    ]
                    if line is not None
                )
            )
            if __event_emitter__:
                await __event_emitter__(
                    {
                        "type": "citation",
                        "data": {
                            "document": [text],
                            "metadata": [{"source": link, "name": f"[{n}] {title}"}],
                            "source": {"name": f"[{n}] {title}", "url": link},
                        },
                    }
                )

        await _status(__event_emitter__, f"{len(hits)} hits", done=True)
        return "\n\n".join(parts)

    async def read_document(
        self,
        document_id: str,
        __event_emitter__: Emitter = None,
        __oauth_token__: Optional[dict] = None,
    ) -> str:
        """
        Read the whole text of one document from the knowledge base, when the hits of
        search_knowledge_base are not enough.
        :param document_id: The document ID from a hit of search_knowledge_base.
        :return: The document text, cut at 50,000 characters.
        """
        document_id = document_id.strip()
        if not UUID.fullmatch(document_id):
            return "Reading failed: the document ID must be the UUID from a hit of search_knowledge_base."
        await _status(__event_emitter__, "Reading the document")
        try:
            data = await self._call("GET", f"/api/documents/{document_id}/text", self._token(__oauth_token__))
        except Exception as e:
            await _status(__event_emitter__, "Reading failed", done=True)
            return f"Reading failed: {e}"
        await _status(__event_emitter__, "Document read", done=True)
        text = data.get("text", "") if isinstance(data, dict) else str(data)
        return text[:50_000]


async def _status(emitter: Emitter, description: str, done: bool = False) -> None:
    if emitter:
        await emitter({"type": "status", "data": {"description": description, "done": done}})
