import { nameSuggestion, needsRoster } from "./voice-names.ts";
import { voiceDelegation } from "./voice-review.ts";

type Name = { id: string; name: string };
type Load = () => Promise<Name[] | undefined>;
type Prepared = {
  text: string;
  started: number;
  loading: ReturnType<Load>;
  suggestion?: ReturnType<typeof nameSuggestion>;
};

// One local roster read per utterance. No transcript goes into the RPC and no
// draft, task or confirmation is created until the final text is checked.
export class VoiceRoster {
  private candidate?: Prepared | undefined;
  private revision = 0;

  clear = () => {
    this.candidate = undefined;
    this.revision++;
  };

  // Plain installations do not run a partial-transcription model. Start only
  // the local names lookup on speech onset, and discard the previous wording.
  begin(load: Load) {
    this.clear();
    this.candidate = {
      text: "",
      started: performance.now(),
      loading: load().catch(() => undefined),
    };
  }

  preview(text: string, load: Load) {
    if (!needsRoster(text) && !voiceDelegation(text)) {
      if (this.candidate?.text)
        this.candidate = { ...this.candidate, text: "", suggestion: undefined };
      return;
    }
    const previous = this.candidate;
    if (previous?.text === text) return;
    const candidate: Prepared = {
      text,
      started: previous?.started ?? performance.now(),
      loading: previous?.loading ?? load().catch(() => undefined),
    };
    this.candidate = candidate;
    void candidate.loading.then((roster) => {
      if (roster && this.candidate === candidate)
        candidate.suggestion = nameSuggestion(
          text,
          roster.map((bot) => bot.name),
        );
    });
  }

  async read(text: string, load: Load, review: boolean) {
    const candidate = this.candidate;
    this.candidate = undefined;
    const revision = this.revision;
    const reusable = !review && candidate && performance.now() - candidate.started < 15_000;
    let roster = reusable ? await candidate.loading : undefined;
    if (!roster || revision !== this.revision) {
      const before = this.revision;
      roster = await load();
      if (before !== this.revision) roster = undefined;
    }
    const names = roster?.map((bot) => bot.name) ?? [];
    // A correction may change only one syllable. Never infer the final recipient
    // from a prefix match, and never use a preview for a confirmation.
    const suggestion = review
      ? undefined
      : reusable && revision === this.revision && candidate.text === text && candidate.suggestion
        ? candidate.suggestion
        : nameSuggestion(text, names);
    return { roster, names, suggestion };
  }
}
