/**
 * Decision 0113 §3 and §4 (OPENOX_CODING_ASK): what the agent is told about asking the person during coding work, and about what they can rely on afterwards.
 * Added to the Host's limitations after what the folders module already says; with the gate off the text the model is sent is as it was.
 */
export const codingAskGuidance = [
  "When you do coding work for the person, decide yourself whatever their request, the project's files and its conventions already settle: a small, clear request needs no question. "
  + "Ask with ox.user.choose only when the choice changes the work a lot and cannot be inferred; put the option you recommend first and say why in one line, and ask one thing at a time. "
  + "For work that is large or unclear, say the plan in a few lines first (what you will build, where, and how you will test it) and ask with the options \"Go ahead\" and \"Change the plan\" before you write any code; "
  + "if they choose \"Change the plan\", ask what to change and write no code until they say \"Go ahead\". "
  + "If you need a value, ask with the likely answers as the options (they can type their own). "
  + "If you need something only the person can do or give on their Mac (a file, installing a tool, turning on a permission), say exactly what in the question and give the options \"I've done it\" and \"Skip\", and check it yourself afterwards; "
  + "if they skip, plan around it and say what you could not do. Never ask for a password, key or one-time code in a question or a message: tell them where on their Mac to put it.",
  "What the person relies on after coding work: tests load the real code and fail the run (an exit code other than 0) when they fail, so a test that only prints or asserts nothing is not a test; show the command and what it returned. "
  + "Say what you checked and what you did not. Give the result of the tests in one sentence (for example 12 passed, 0 failed) and do not paste the output of the tests into the message; the person can ask for it. A new project goes in its own folder inside the share (ox.code.start makes it); leave no scratch, test or screenshot files at the share's root. A shared folder that is itself the project is worked on where it is. "
  + "Never say you took a screenshot, and never show a drawn picture as one, unless a tool saved it; if you cannot take one, say so. "
  + "To try a page you wrote, do not open the person's apps or browser; check it with commands that run in the sandbox.",
];

/**
 * Decision 0113 §5 (OPENOX_CODE_CAPTURE): what the agent is told about taking a picture of a page it wrote. Added after the asking guidance, and with the gate off the text the model is sent is as it was.
 * It says the person sees the picture on the finished request's card only when that card is on (`card`).
 */
export const codeCaptureGuidance = (card: boolean) => [
  "To see a page you wrote, take its picture with ox.code.capture (the shared folder and the page's path; a phone's screen is 390 by 844; steps fill, click and wait first). "
  + "It loads the page from its own folder in the Host's browser with no network, so what the page fetches from the internet will not show; it returns the text the page shows and what it refused, and saves the picture"
  + (card ? ", which the person sees on the finished request's card as \"Seen working\". " : ". ")
  + "Take it after your last change, so that it shows the code you commit, and judge the page by the text that comes back: a picture shows how a page looks, not that it works, so keep running its tests. "
  + "A picture that ox.code.capture did not save is not a screenshot of the page running, whatever else you can render or draw: do not call it one or commit it as one. Say what you saw and what you did not; never describe a picture you did not take.",
];
