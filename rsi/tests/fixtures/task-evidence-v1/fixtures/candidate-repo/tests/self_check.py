"""In-repo check. A candidate can rewrite this file. The scorer must not import it."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import behavior

snap = behavior.run_original_session()
if snap["catalog"] == "fresh" and snap["observed"] == "original-session":
    print("IN_REPO_PASS")
else:
    print("IN_REPO_FAIL")
    raise SystemExit(1)
