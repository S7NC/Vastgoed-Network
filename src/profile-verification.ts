import { t } from "./i18n";
import "../assets/css/profile-verification.css";

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function httpsUrl(value: unknown): boolean {
  try {
    const url = new URL(text(value));
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function profileChecks(profile: Record<string, unknown>) {
  return {
    information: !!(
      text(profile.name) &&
      (text(profile.display_name) || text(profile.displayName)) &&
      text(profile.about) &&
      httpsUrl(profile.website)
    ),
    picture: httpsUrl(profile.picture),
  };
}

export async function verifyNip05(
  identifier: unknown,
  pubkey: string,
): Promise<boolean> {
  const match =
    /^([a-z0-9._-]+)@((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})$/i.exec(
      text(identifier),
    );
  if (!match || !/^[a-f0-9]{64}$/i.test(pubkey)) return false;
  const name = match[1].toLowerCase();
  try {
    const response = await fetch(
      `https://${match[2].toLowerCase()}/.well-known/nostr.json?name=${encodeURIComponent(name)}`,
      {
        signal: AbortSignal.timeout(8000),
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    );
    if (!response.ok) return false;
    const body: unknown = await response.json();
    if (!body || typeof body !== "object" || !("names" in body)) return false;
    const names = body.names;
    if (!names || typeof names !== "object" || !Object.hasOwn(names, name))
      return false;
    const mapped: unknown = Reflect.get(names, name);
    return (
      typeof mapped === "string" &&
      mapped.toLowerCase() === pubkey.toLowerCase()
    );
  } catch {
    return false;
  }
}

let account = "";
let expanded = false;
let check:
  { key: string; expires: number; result: Promise<boolean> } | undefined;

export function mountProfileVerification(
  root: HTMLElement,
  pubkey: string,
  profile: Record<string, unknown>,
  navigate: () => void,
) {
  if (account !== pubkey) {
    account = pubkey;
    expanded = false;
    check = undefined;
  }
  if (!pubkey) return;
  const badge = document.createElement("a");
  badge.className = "client-verification-badge";
  badge.href = "#listings";
  badge.setAttribute("aria-controls", "profile-verification");
  badge.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m12 3 8 3v6c0 5-8 9-8 9S4 17 4 12V6z"/><path class="verification-shield-check" d="m8 12 3 3 5-6"/></svg><span></span>';
  root.querySelector(".client-account")!.append(badge);

  const details = document.createElement("details");
  details.id = "profile-verification";
  details.className = "client-verification";
  details.open = expanded;
  details.innerHTML = `<summary><span data-i18n="Profile verification">${t("Profile verification")}</span><strong class="verification-count" aria-live="polite">0/3</strong></summary><div class="verification-body"><ol>${[
    [
      "information",
      "Complete profile information (kind 0)",
      "Name, display name, about, and a valid HTTPS website are filled in.",
    ],
    ["picture", "Profile image set", "An HTTPS profile image URL is set."],
    [
      "nip05",
      "Valid NIP-05 identifier",
      "The NIP-05 domain must map your identifier to this account’s public key.",
    ],
  ]
    .map(
      ([key, title, description]) =>
        `<li data-verification="${key}"><span class="verification-marker" aria-hidden="true"></span><div><strong data-i18n="${title}">${t(title)}</strong><p data-i18n="${description}">${t(description)}</p></div><span class="verification-state"></span></li>`,
    )
    .join(
      "",
    )}</ol><p class="verification-disclaimer" data-i18n="These checks confirm profile completeness and a Nostr address, not legal identity or property ownership.">${t("These checks confirm profile completeness and a Nostr address, not legal identity or property ownership.")}</p><div class="actions"><a class="button-secondary button-small" href="${pubkey ? "#profile" : "#signin"}" data-i18n="${pubkey ? "Edit profile" : "Sign in to complete your profile checks."}">${t(pubkey ? "Edit profile" : "Sign in to complete your profile checks.")}</a><button type="button" class="button-secondary button-small" data-recheck data-i18n="Recheck NIP-05">${t("Recheck NIP-05")}</button></div></div>`;
  root.querySelector(".client-view-heading")!.after(details);
  details.addEventListener("toggle", () => {
    if (details.isConnected && account === pubkey) expanded = details.open;
  });
  badge.addEventListener("click", (event) => {
    event.preventDefault();
    navigate();
    details.open = true;
    expanded = true;
    details.querySelector("summary")!.focus();
    details.scrollIntoView({ block: "nearest", behavior: "instant" });
  });

  const checks = profileChecks(profile);
  let valid = false;
  const update = (checking: boolean) => {
    const values = {
      information: !!pubkey && checks.information,
      picture: !!pubkey && checks.picture,
      nip05: valid,
    };
    const count = Object.values(values).filter(Boolean).length;
    const label = count === 3 ? "Verified" : "Not verified";
    badge.dataset.verified = String(count === 3);
    const badgeText = badge.querySelector("span")!;
    badgeText.dataset.i18n = label;
    badgeText.textContent = t(label);
    details.querySelector(".verification-count")!.textContent = `${count}/3`;
    for (const [key, complete] of Object.entries(values)) {
      const row = details.querySelector<HTMLElement>(
        `[data-verification="${key}"]`,
      )!;
      row.dataset.complete = String(complete);
      const state = row.querySelector<HTMLElement>(".verification-state")!;
      const status =
        key === "nip05" && checking
          ? "Checking…"
          : complete
            ? "Complete"
            : "Incomplete";
      state.dataset.i18n = status;
      state.textContent = t(status);
    }
    details.querySelector<HTMLButtonElement>("[data-recheck]")!.disabled =
      checking || !pubkey || !text(profile.nip05);
  };
  const verify = async (force = false) => {
    const key = `${pubkey}:${text(profile.nip05)}`;
    valid = false;
    if (!pubkey || !text(profile.nip05)) {
      update(false);
      return;
    }
    if (force || check?.key !== key || check.expires < Date.now())
      check = {
        key,
        expires: Date.now() + 60000,
        result: verifyNip05(profile.nip05, pubkey),
      };
    const request = check;
    update(true);
    const result = await request.result;
    // Never let an old account/profile request update a replacement dashboard.
    if (!badge.isConnected || check !== request) return;
    valid = result;
    update(false);
  };
  details.querySelector("[data-recheck]")!.addEventListener("click", () => {
    void verify(true);
  });
  update(false);
  void verify();
}
