"""The service's settings."""

from .ini import load_ini


def database_url(text):
    """The database URL from a settings file's [database] section."""
    db = load_ini(text)["database"]
    return f"postgres://{db['user']}@{db['host']}:{db.get('port', '5432')}/{db['name']}"
