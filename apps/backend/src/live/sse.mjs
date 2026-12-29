// Cuts a Server-Sent Events stream into messages. Its chunks may be cut anywhere, even in the middle of a character.

/**
 * Returns the function to call with each chunk. `onMessage({ event, data })` is called for each message
 * that has data. A comment, which starts with ":", is not a message.
 */
export function createSplitter(onMessage) {
  const decoder = new TextDecoder();
  let rest = "";
  let event = "";
  let data = [];
  return (chunk) => {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop();
    for (const line of lines.map((text) => text.replace(/\r$/, ""))) {
      if (line === "") {
        const message = { event: event || "message", data: data.join("\n") };
        const hasData = data.length > 0;
        [event, data] = ["", []];
        if (hasData) onMessage(message);
        continue;
      }
      const [, field, value = ""] = /^([^:]*)(?:: ?(.*))?$/s.exec(line);
      if (field === "data") data.push(value);
      else if (field === "event") event = value;
    }
  };
}
