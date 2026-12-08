"""port.py <want>: print the local port for a tunnel, want if it's free, else any.

Free means on 127.0.0.1, where the tunnel listens, and on ::1, because a browser opening
`localhost` tries ::1 first and a process holding that port there would get the page instead
of the tunnel. Any bind error but a missing ::1 counts as taken: Linux refuses ports below 1024
with EACCES, and ssh would then fail to listen. The probe sockets don't set SO_REUSEADDR: with
it, macOS lets the bind past a listener on 0.0.0.0 or [::]. Twenty tries, so a bind that always
fails (a sandbox refusing ::1) ends in an error instead of a loop.
"""
import errno
import socket
import sys


def free(port):
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            s = socket.socket(family)
        except OSError:
            continue
        try:
            s.bind((host, port))
        except OSError as e:
            if e.errno != errno.EADDRNOTAVAIL:
                return False
        finally:
            s.close()
    return True


port = int(sys.argv[1])
for _ in range(20):
    if free(port):
        print(port)
        break
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
else:
    sys.exit("No free local port: binding 127.0.0.1 and ::1 kept failing")
