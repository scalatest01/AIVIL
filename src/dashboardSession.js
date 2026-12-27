// The admin key the dashboard works with. It decides whose data is shown, so it
// must not outlive a change of account: signing in or out with email and password
// anywhere on the site forgets it, in this tab and in every other one.
const KEY = "aivil_key";
// Changes with every such sign-in or sign-out. It holds no account data.
export const SWITCH = "aivil_switch";

const switchMark = () => localStorage.getItem(SWITCH) || "";

export function forgetDashboardKey() {
  sessionStorage.removeItem(KEY);
  sessionStorage.removeItem(SWITCH);
  sessionStorage.removeItem("aivil_demo");
}

export function accountChanged() {
  localStorage.setItem(SWITCH, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  forgetDashboardKey();
}

export function rememberKey(key) {
  sessionStorage.setItem(KEY, key);
  if (switchMark()) sessionStorage.setItem(SWITCH, switchMark());
}

export function storedKey() {
  const key = sessionStorage.getItem(KEY);
  if (!key) return "";
  if ((sessionStorage.getItem(SWITCH) || "") === switchMark()) return key;
  forgetDashboardKey();
  return "";
}
