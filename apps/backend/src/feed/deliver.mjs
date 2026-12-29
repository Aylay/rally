// Hands messages to rally-ingest and waits for its answer. `invoke(payload)` performs the call.
export const createDeliver = (invoke) => async (input) => {
  const { FunctionError, Payload } = await invoke(JSON.stringify(input));
  // The call itself succeeds when the function fails: only this field tells.
  if (FunctionError) throw Object.assign(new Error("rally-ingest failed"), { name: "FunctionError" });
  return JSON.parse(Buffer.from(Payload).toString("utf8"));
};
