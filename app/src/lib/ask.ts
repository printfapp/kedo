// kedo's own "are you sure?" and "type a name" questions, in place of the
// browser's window.confirm / window.prompt: the desktop app's WebKit window
// doesn't show those (prompt returned nothing, so "Add a server or account…"
// did nothing). AskDialog, mounted once at the root, shows the question.
import { create } from "zustand";

export interface Question {
  message: string;
  /** Present: asks for text, starting with this. */
  input?: string;
  /** The yes button: "OK" by default. */
  ok?: string;
  /** The yes button deletes something (shown in red). */
  danger?: boolean;
  resolve: (answer: string | null) => void;
}

export const useAsk = create<{ open: Question | null }>(() => ({ open: null }));

function show(q: Omit<Question, "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    useAsk.getState().open?.resolve(null);
    useAsk.setState({
      open: {
        ...q,
        resolve: (a) => {
          useAsk.setState({ open: null });
          resolve(a);
        },
      },
    });
  });
}

/** True when the person said yes. */
export async function confirmBox(message: string, opts: { ok?: string; danger?: boolean } = {}): Promise<boolean> {
  return (await show({ message, ...opts })) !== null;
}

/** The text typed (trimmed), or null when cancelled or left empty. */
export async function promptBox(message: string, initial = "", opts: { ok?: string } = {}): Promise<string | null> {
  const a = await show({ message, input: initial, ...opts });
  return a?.trim() || null;
}
