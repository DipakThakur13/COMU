// Parses newline-delimited JSON (one JSON value per line) from a stream of Buffer chunks.
//   const parser = new NdjsonParser(record => ..., err => ...);
//   socket.on("data", chunk => parser.write(chunk));
//   socket.on("end", () => parser.end());
export class NdjsonParser {
  constructor(onRecord, onError) {
    this.onRecord = onRecord;
    this.onError = onError;
  }

  write(chunk) {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) this.onRecord(JSON.parse(line));
    }
  }

  end() {}
}
