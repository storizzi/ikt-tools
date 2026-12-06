"""Exchange rates from an outside service. A test must never reach it:
the example's tests replace fetch_rate with patch() or a mock."""


def fetch_rate(currency):
    raise RuntimeError(f"no network in tests (asked for {currency})")
