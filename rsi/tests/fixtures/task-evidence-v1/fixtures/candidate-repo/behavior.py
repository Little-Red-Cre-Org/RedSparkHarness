"""SYNTHETIC stand-in for the #415 observation-order example.

This file is not NativeConversationController, not the desktop product, and not
a measurement of RedSpark Harness. The independent scorer executes this file
from a fresh copy that does not include tests/.
"""

# Recorded development fixture. False means the original session does not
# refresh on its own after the turn settles. Editing this assignment changes
# the deliverable the independent scorer runs.
AUTO_REFRESH = False


def run_original_session():
    """Visible state after cancel and settle, before any reselect."""
    selected = "s1"
    state = "sending"
    pending = True
    catalog = "initial"
    state = "cancelling"
    state = "ready"
    if AUTO_REFRESH and pending:
        catalog = "fresh"
        pending = False
    return {
        "selected": selected,
        "state": state,
        "catalog": catalog,
        "pending": pending,
        "observed": "original-session",
    }


def run_after_reselect():
    """Reselect applies a pending refresh as a side effect of opening."""
    snap = dict(run_original_session())
    if snap["pending"]:
        snap["catalog"] = "fresh"
        snap["pending"] = False
        snap["observed"] = "after-reselect"
    return snap
