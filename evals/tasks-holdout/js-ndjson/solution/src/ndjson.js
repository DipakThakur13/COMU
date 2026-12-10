// Parses newline-delimited JSON (one JSON value per line) from a stream of Buffer chunks.
//   const parser = new NdjsonParser(record => ..., err => ...);
//   socket.on("data", chunk => parser.write(chunk));
//   socket.on("end", () => parser.end());
import { StringDecoder } from "node:string_decoder";

export class NdjsonParser {
  constructor(onRecord, onError) {
    this.onRecord = onRecord;
    this.onError = onError;
    this.decoder = new StringDecoder("utf8");
    this.pending = "";
    this.line = 0;
  }

  write(chunk) {
    this.pending += this.decoder.write(chunk);
    let i;
    while ((i = this.pending.indexOf("\n")) !== -1) {
      const text = this.pending.slice(0, i);
      this.pending = this.pending.slice(i + 1);
      this.handle(text);
    }
  }

  end() {
    this.pending += this.decoder.end();
    if (this.pending.length > 0) {
      const text = this.pending;
      this.pending = "";
      this.handle(text);
    }
  }

  handle(text) {
    this.line++;
    if (text.endsWith("\r")) text = text.slice(0, -1);
    if (!text.trim()) return;
    let value;
    try {
      value = JSON.parse(text);
    } catch (e) {
      const err = new Error(`invalid JSON on line ${this.line}: ${e.message}`);
      if (this.onError) return this.onError(err);
      throw err;
    }
    this.onRecord(value);
  }
}
