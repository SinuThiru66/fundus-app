// Local stand-in for https://www.gstatic.com/firebasejs/<v>/firebase-app.js (tests/review_app/preview.py routes the SDK here).
export function initializeApp(config) { return { config, fake: true }; }
