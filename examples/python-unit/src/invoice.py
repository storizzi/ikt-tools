"""The code under test: a tiny invoicing module."""
import os

import rates


def total(lines):
    """Price times quantity, summed, to the penny."""
    return round(sum(line["price"] * line["qty"] for line in lines), 2)


def convert(amount, currency):
    """An amount in another currency, at the service's rate."""
    return round(amount * rates.fetch_rate(currency), 2)


def number(seq):
    """An invoice number: the INVOICE_PREFIX setting (default INV) and a sequence."""
    return f"{os.environ.get('INVOICE_PREFIX', 'INV')}-{seq:04d}"


def write(lines, folder):
    """Write the invoice as text into folder; returns the file's path."""
    path = os.path.join(folder, "invoice.txt")
    with open(path, "w") as f:
        for line in lines:
            f.write(f"{line['qty']} x {line['price']:.2f}\n")
        f.write(f"total {total(lines):.2f}\n")
    return path
