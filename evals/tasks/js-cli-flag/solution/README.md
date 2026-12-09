# cleanup

Deletes files older than a number of days from a folder (recursively).

```
node bin/cleanup.js <dir> --days N
```

Options:

- `--days N`: delete files last modified more than N days ago (required)
- `--dry-run`: list what would be deleted without deleting anything
- `--help`: show usage
