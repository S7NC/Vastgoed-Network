import {
  finalizeEvent,
  getPublicKey,
  nip19,
  type Event,
  type EventTemplate,
} from "nostr-tools";

export interface SignerSession {
  readonly pubkey: string;
  sign(template: EventTemplate): Promise<Event>;
  destroy(): void;
}

export function importSigner(value: string): SignerSession {
  let decoded;
  try {
    decoded = nip19.decode(value.trim());
  } catch {
    throw new Error("Enter a valid nsec private key.");
  }
  if (decoded.type !== "nsec")
    throw new Error("Enter an nsec private key in the private-key field.");
  const secret = decoded.data;
  let pubkey: string;
  try {
    pubkey = getPublicKey(secret);
  } catch {
    secret.fill(0);
    throw new Error("Enter a valid nsec private key.");
  }
  let destroyed = false;
  return {
    pubkey,
    async sign(template) {
      if (destroyed)
        throw new Error("The signing session has ended. Sign in again.");
      return finalizeEvent(
        { ...template, tags: template.tags.map((tag) => [...tag]) },
        secret,
      );
    },
    destroy() {
      secret.fill(0);
      destroyed = true;
    },
  };
}

export function showSignIn(options: {
  adopt: (
    key: string,
    signer: SignerSession | undefined,
    signal: AbortSignal,
  ) => Promise<void>;
  extension: (signal: AbortSignal) => Promise<void>;
}): HTMLDialogElement {
  const existing = document.querySelector<HTMLDialogElement>("#auth-dialog");
  if (existing) return existing;
  const dialog = document.createElement("dialog");
  dialog.id = "auth-dialog";
  dialog.className = "auth-dialog";
  dialog.setAttribute("aria-labelledby", "auth-title");
  dialog.setAttribute("aria-describedby", "auth-warning");
  dialog.innerHTML = `
    <h2 id="auth-title">Sign In</h2>
    <p id="auth-warning">A Nostr browser extension is preferred: it keeps your private key outside this page. Imported keys stay in memory only until sign out, identity change or leaving this page. Never use a shared or untrusted device.</p>
    <button type="button" data-auth-extension>Use browser extension</button>
    <form id="nsec-login" autocomplete="off">
      <label class="field" for="auth-nsec">Private key (nsec)</label>
      <input id="auth-nsec" name="nsec" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" required aria-describedby="auth-warning">
      <button type="submit">Sign in for this session</button>
    </form>
    <form id="auth-public-login" autocomplete="off">
      <label class="field" for="auth-npub">Public key (npub), read-only</label>
      <input id="auth-npub" name="npub" autocomplete="off" autocapitalize="off" spellcheck="false" required>
      <button type="submit" class="button-secondary">Continue read-only</button>
    </form>
    <p data-auth-error role="alert"></p>
    <button type="button" class="button-secondary" data-auth-cancel>Cancel</button>`;
  const password = dialog.querySelector<HTMLInputElement>("#auth-nsec")!;
  const error = dialog.querySelector<HTMLElement>("[data-auth-error]")!;
  let busy = false;
  let cancelled = false;
  let pendingSigner: SignerSession | undefined;
  const request = new AbortController();
  const clear = () => {
    dialog.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      input.value = "";
    });
    request.abort();
    pendingSigner?.destroy();
    pendingSigner = undefined;
    cancelled = true;
  };
  dialog.addEventListener("cancel", clear);
  dialog.addEventListener("close", () => {
    clear();
    dialog.remove();
  });
  dialog.querySelector("[data-auth-cancel]")!.addEventListener("click", () => {
    clear();
    dialog.close();
  });
  async function submit(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    error.textContent = "";
    dialog
      .querySelectorAll<HTMLButtonElement>("button:not([data-auth-cancel])")
      .forEach((button) => {
        button.disabled = true;
      });
    try {
      await action();
      if (!cancelled) {
        pendingSigner = undefined;
        dialog.close();
      }
    } catch (reason) {
      if (!cancelled)
        error.textContent =
          reason instanceof Error
            ? reason.message
            : "Could not sign in. Please try again.";
    } finally {
      busy = false;
      dialog.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
        button.disabled = false;
      });
    }
  }
  dialog.querySelector("#nsec-login")!.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) {
      password.value = "";
      return;
    }
    let signer: SignerSession;
    try {
      signer = importSigner(password.value);
    } catch (reason) {
      error.textContent = (reason as Error).message;
      password.value = "";
      password.focus();
      return;
    }
    password.value = "";
    pendingSigner = signer;
    void submit(async () => {
      try {
        await options.adopt(signer.pubkey, signer, request.signal);
      } catch (reason) {
        signer.destroy();
        throw reason;
      }
    });
  });
  dialog
    .querySelector("#auth-public-login")!
    .addEventListener("submit", (event) => {
      event.preventDefault();
      password.value = "";
      const input = dialog.querySelector<HTMLInputElement>("#auth-npub")!;
      const value = input.value.trim();
      input.value = "";
      void submit(async () => {
        let decoded;
        try {
          decoded = nip19.decode(value);
        } catch {
          throw new Error(
            "Enter a valid public npub. Never enter a private key here.",
          );
        }
        if (decoded.type !== "npub") {
          if (decoded.type === "nsec") decoded.data.fill(0);
          throw new Error(
            "Enter a public npub, not an nsec or another Nostr identifier.",
          );
        }
        await options.adopt(decoded.data, undefined, request.signal);
      });
    });
  dialog
    .querySelector("[data-auth-extension]")!
    .addEventListener("click", () => {
      password.value = "";
      void submit(() => options.extension(request.signal));
    });
  document.body.append(dialog);
  dialog.showModal();
  password.focus();
  return dialog;
}
