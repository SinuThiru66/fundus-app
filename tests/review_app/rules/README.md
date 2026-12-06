Emulator test of the Firestore rules of Fundus Review (`review-app/firestore.rules`): claims, reading, items (comments,
checks, marks incl. the multi-stroke pen as strings), updates, deletes and progress, with the documents that
`review-app/public/app.js` and `fundus/review_sync.py` write. Needs Java ≥ 21 and firebase-tools; the `demo-` project id
keeps it offline (no login, no real project). Run after every change to the rules:

    cd tests/review_app/rules && npm install
    JAVA_HOME=/path/to/jdk-21 PATH=/path/to/jdk-21/bin:$PATH npm test
