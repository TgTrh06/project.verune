from __future__ import annotations

import pytest

from app.reconciliation.document_extractor import clear_extraction_cache
from app.reconciliation.llm_client import default_llm_client


@pytest.fixture(autouse=True)
def _reset_agent_caches_between_tests() -> None:
    clear_extraction_cache()
    default_llm_client.reset_circuit_breakers()
