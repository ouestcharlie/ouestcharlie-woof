/**
 * Best-effort calls to the MCP host whose failures are still reported.
 *
 * A view's `updateModelContext` / `sendMessage` run inside the host: when the
 * host rejects or drops them, the view is the only party that knows. A failure
 * must never break the view, but it must leave a trace: it is logged to the
 * console and passed to `report`, which can forward it to the server log.
 */

const DETAIL_MAX = 200;

function errorDetail(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/**
 * Await `invoke()`, a host call named `name`. A call that throws, or resolves
 * with `{ isError: true }`, is logged and passed to
 * `report(name, outcome, detail)` with `outcome` "threw" or "isError".
 * Never throws, including when `report` itself fails.
 *
 * @param {string} name e.g. "sendMessage"
 * @param {() => Promise<unknown>} invoke
 * @param {(name: string, outcome: 'threw' | 'isError', detail: string) => unknown} [report]
 * @returns {Promise<boolean>} true if the call succeeded
 */
export async function reportedHostCall(name, invoke, report) {
  let outcome;
  let detail;
  try {
    const result = await invoke();
    if (!result?.isError) return true;
    outcome = 'isError';
    detail = errorDetail(result.content ?? result);
  } catch (err) {
    outcome = 'threw';
    detail = errorDetail(err);
  }
  detail = detail.slice(0, DETAIL_MAX);
  console.warn(`Host call ${name} failed (${outcome}): ${detail}`);
  if (report) {
    try {
      await report(name, outcome, detail);
    } catch (err) {
      console.warn(`Could not report failed host call ${name}: ${errorDetail(err)}`);
    }
  }
  return false;
}
