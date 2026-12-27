"""Canonical instrument catalog shared by the engine, API and dashboard.

Each account maps every canonical instrument to its own exact broker symbol.
The broker symbol name is broker-specific (for example NAS100 on Pepperstone
and US100.cash on FTMO), while copy rules and mappings use the canonical key.
"""
import re

CATALOG = {
    'XAUUSD': {
        'label': 'Gold (XAU/USD)',
        'short': 'Gold',
        'display': 'XAU/USD',
        'defaults': {'Pepperstone': 'XAUUSD', 'FTMO': 'XAUUSD'},
    },
    'NAS100': {
        'label': 'NAS100',
        'short': 'NAS100',
        'display': 'NAS100',
        'defaults': {'Pepperstone': 'NAS100', 'FTMO': 'US100.cash'},
    },
}
ORDER = ('XAUUSD', 'NAS100')

# Broker asset names that identify the NAS100/USTEC index family. The exact
# broker symbol name still has to match the account's configured symbol.
NAS100_BASE_ASSETS = {'USTEC', 'NAS100', 'US100', 'US100CASH', 'NASDAQ', 'NASDAQ100', 'NDX', 'TECH100', 'USTEC100'}


def normalize(name):
    """Case- and punctuation-insensitive comparison for broker symbol names."""
    return re.sub(r'[^A-Z0-9]', '', str(name or '').upper())


def catalog():
    return [{'key': key, 'label': CATALOG[key]['label'], 'short': CATALOG[key]['short'], 'display': CATALOG[key]['display']} for key in ORDER]


def label(key):
    return CATALOG.get(key, {}).get('label', key)


def display(key):
    return CATALOG.get(key, {}).get('display', key)


def validate(key, light, asset_names):
    """Return a problem description when a matched broker symbol is not the
    semantic instrument `key`, otherwise None."""
    if key not in CATALOG:
        return 'Unknown instrument.'
    base = normalize(asset_names.get(light.baseAssetId, ''))
    quote = normalize(asset_names.get(light.quoteAssetId, ''))
    if key == 'XAUUSD':
        if base != 'XAU' or quote != 'USD':
            return 'The selected symbol is not XAU/USD.'
    elif key == 'NAS100':
        if quote != 'USD' or base not in NAS100_BASE_ASSETS:
            return 'The selected symbol is not NAS100/US100.'
    return None
