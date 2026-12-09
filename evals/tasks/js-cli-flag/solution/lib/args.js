export function usage() {
  return [
    "usage: cleanup <dir> --days N",
    "",
    "  --days N   delete files last modified more than N days ago",
    "  --dry-run  show what would be deleted, delete nothing",
    "  --help     show this help",
  ].join("\n");
}

export function parseArgs(argv) {
  const options = { dir: undefined, days: undefined, help: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--days") {
      options.days = Number(argv[++i]);
      if (!Number.isFinite(options.days) || options.days < 0) throw new Error("--days needs a number of days");
    } else if (arg.startsWith("-")) throw new Error(`unknown option ${arg}`);
    else if (options.dir === undefined) options.dir = arg;
    else throw new Error(`unexpected argument ${arg}`);
  }
  if (!options.help && (options.dir === undefined || options.days === undefined)) throw new Error("a folder and --days are required");
  return options;
}
