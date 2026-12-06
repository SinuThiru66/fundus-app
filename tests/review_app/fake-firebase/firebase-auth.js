// Local stand-in for firebase-auth.js: an anonymous user that signs in at once (no network).
const auth = { currentUser: null, listeners: new Set() };
export function getAuth() { return auth; }
export async function signInAnonymously(a) {
  a.currentUser = { uid: 'fake-uid-1', isAnonymous: true };
  a.listeners.forEach((f) => setTimeout(() => f(a.currentUser)));
  return { user: a.currentUser };
}
export async function signOut(a) { a.currentUser = null; }
export function onAuthStateChanged(a, cb) {
  a.listeners.add(cb);
  setTimeout(() => cb(a.currentUser));
  return () => a.listeners.delete(cb);
}
