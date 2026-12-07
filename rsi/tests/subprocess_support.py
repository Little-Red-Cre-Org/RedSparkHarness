"""Make the RSI source tree importable in a fresh test interpreter."""

import os
from pathlib import Path


def source_environment() -> dict[str, str]:
    """Use the source tree because pytest's pythonpath only affects the parent."""
    source = Path(__file__).resolve().parents[1] / "src"
    return {**os.environ, "PYTHONPATH": str(source)}
