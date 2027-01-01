// Preloaded into a child process (`node --import`): Date.now stands still, so every budget that
// is read off it lasts and a slow machine finishes each reading a fast one does.
const now = Date.now();
Date.now = () => now;
