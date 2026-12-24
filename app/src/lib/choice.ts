// A question with a few choices and "Remember my choice" (deleting a
// linked task, dropping a task into a chain). ChoiceDialog shows it.
import { create } from "zustand";

export interface ChoiceOption<T extends string> {
  id: T;
  label: string;
  hint: string;
}

interface Asking {
  title: string;
  text?: string;
  options: ChoiceOption<string>[];
  /** Where the remembered answer can be changed later. */
  settingsHint: string;
  resolve: (answer: { id: string; remember: boolean } | null) => void;
}

export const useChoice = create<{ open: Asking | null }>(() => ({ open: null }));

/** Asks; resolves with the choice (and whether to remember it), or null when cancelled. */
export function askChoice<T extends string>(q: {
  title: string;
  text?: string;
  options: ChoiceOption<T>[];
  settingsHint: string;
}): Promise<{ id: T; remember: boolean } | null> {
  return new Promise((resolve) => {
    useChoice.setState({
      open: {
        ...q,
        resolve: (a) => {
          useChoice.setState({ open: null });
          resolve(a as { id: T; remember: boolean } | null);
        },
      },
    });
  });
}
