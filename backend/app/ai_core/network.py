"""Where a server is, judged from its address alone: decides about plain http and about consent."""

import ipaddress
import re
from urllib.parse import urlsplit

THIS_DEVICE, PRIVATE, INTERNET = "this-device", "private-network", "internet"
ORDER = (THIS_DEVICE, PRIVATE, INTERNET)
_PRIVATE_NAME = re.compile(r"\.(local|ts\.net|lan|home\.arpa|internal|intranet|corp)$")
_CGNAT = ipaddress.ip_network("100.64.0.0/10")  # Tailscale


def network_of_host(raw: str) -> str:
    host = raw.lower().strip("[]").rstrip(".")
    if not host:
        return INTERNET
    # A container reaches the computer it runs on by this name.
    if host in ("localhost", "host.docker.internal") or host.endswith(".localhost"):
        return THIS_DEVICE
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return PRIVATE if _PRIVATE_NAME.search(host) or "." not in host else INTERNET
    ip = getattr(ip, "ipv4_mapped", None) or ip
    if ip.is_loopback:
        return THIS_DEVICE
    if ip.version == 4:
        first, second = ip.packed[0], ip.packed[1]
        private = (
            first == 10 or (first == 172 and 16 <= second <= 31) or (first == 192 and second == 168)
            or (first == 169 and second == 254) or ip in _CGNAT
        )
        return PRIVATE if private else INTERNET
    return PRIVATE if ip.packed[0] & 0xFE == 0xFC or ip.is_link_local else INTERNET


def network_of_url(url: str) -> str:
    try:
        return network_of_host(urlsplit(url).hostname or "")
    except ValueError:
        return INTERNET


def farther(a: str, b: str) -> bool:
    """Whether network `a` is farther from the user's computer than `b`."""
    return ORDER.index(a) > ORDER.index(b)
