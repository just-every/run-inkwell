"""Run RER in a Linux container whose PID 1 does not reap orphaned children."""

import ctypes
import os
import signal
import subprocess
import sys


def main(args):
    if sys.platform != "linux" or not args:
        raise SystemExit("On Linux, run: python3 scripts/rer-with-reaper.py rer <command>")
    set_child_subreaper = 36  # Linux prctl PR_SET_CHILD_SUBREAPER
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(set_child_subreaper, 1, 0, 0, 0) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))

    child = subprocess.Popen(args, start_new_session=True)

    def forward(signum, _frame):
        try:
            os.kill(child.pid, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGINT, forward)
    signal.signal(signal.SIGTERM, forward)
    while True:
        pid, status = os.wait()
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
