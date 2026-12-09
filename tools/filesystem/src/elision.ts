import { ToolError } from "@comu/shared";

/**
 * COMU shortens text it has already sent the model (an old file read, an old write's content) to a
 * note starting with this mark, to keep each request small. A small model sometimes copies what it
 * sees in its own history; a note written into a file would replace real code with a placeholder.
 */
const ELIDED_MARK = "[COMU: elided";

export function refuseElisionNote(text: unknown, what: string): void {
  if (typeof text === "string" && text.includes(ELIDED_MARK)) {
    throw new ToolError(
      `${what} contains "${ELIDED_MARK} …]", a note COMU put in your history in place of text it had already shown you. It is not file content. Write the actual text; read the file first if you need it.`
    );
  }
}
