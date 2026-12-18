"""Launcher for the ABIS AI engine. Works with `python -I` (isolated mode, which
does not put the script folder or current folder on sys.path).

Usage:  python -I ai_engine/run_ai.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from abis_ai.server import main  # noqa: E402

if __name__ == "__main__":
    main()
