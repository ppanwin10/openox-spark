# Feature acceptance

Owner requested a reusable feature-to-case map on November 11, 2026. A changed feature must name the affected case IDs, run the matching bounded packet and record actual results before handoff. Passing source checks does not prove a rendered user outcome. Use the existing protocol, storage-compatibility and eval suites; do not create a fourth general test suite.

## Change gate

Identify affected features from behavior and shared dependencies, not just filenames. Before editing, add missing cases with setup, user actions, expected visible states and authorization/data invariants. After editing, run the smallest affected packet plus required source gates. Record build, client, network/fault method, case outcomes, screenshots and cleanup outside Git. Mark unexecuted or simulated conditions explicitly; a mobile viewport is not a Simulator, a Simulator is not a physical phone, and an unavailable endpoint is not proof of disabled radios or a real cellular route.

Changes to shared authentication, transport, storage or UI helpers also run their dependent feature cases. Failures introduced by the change block delivery; an unavailable required environment must be reported, not silently counted as a pass. Never modify a shared machine's networking, real credentials or other people's work to inject failures. No automated retry of an uncertain mutation.

## Native workspace pilot (NWP)

Run in isolated Apple clients against an actual paired test Host. `OX_NATIVE_WORKSPACE` defaults to NO. No production account or microphone is required.

| Case | Journey | Required outcome |
| --- | --- | --- |
| NWP-01 | Gate off; unpaired, replaced or revoked computer | No change by default. Verify identity and stop, not a phone or other Host fallback. |
| NWP-02–03 | Read chats in SwiftUI; submit a plain message and compare the real browser history. Change the model or epoch before sending, or lose the receipt. | Same Profile and connection. Exactly one accepted message, unchanged drafts on refusal and no uncertain replay to another target. |
| NWP-04 | Drag and move by an alternative action, cancel, cross the section boundary and reopen on another client | Fixed Chat, Search and Create a space. Save only the resulting order. Preserve other pages and pinned Spaces. |
| NWP-05–06 | Hover, switch agent tabs and move the Mac window from inert chrome, including while reading chat | No URL preview or unwanted selection. Check the moving selection, active tab content, keyboard and reduced motion, cursor and actual window position. |
| NWP-07–08 | Mac and paired iPhone, browser control, real gestures and rendered captures | Confirm live data, controls, layout and timing. Record gaps, including any unsupported interactions. |

## Paired phone keyboard and controls (RKI)

| Case | Journey | Required outcome |
| --- | --- | --- |
| RKI-01 | In full-screen control, bring up the software keyboard and tap Up, Down, Left, Right and repeated arrows; continue typing. | Each tap sends one matching key. The typing field, keys and on-screen keyboard stay open. No pointer or underlying page action. |
| RKI-02 | Tap Esc, Tab, fn, F1–F12, forward Delete and each modifier. Exercise text, composition, paste, Return and Backspace. Cancel a press and drag off a key. | Verify exact order at the bridge. A one-shot or locked modifier behaves as shown and releases correctly. No duplicate, cancelled or stale input. |
| RKI-03 | Use Trackpad, Touch, Zoom, Mac moves, the displays, Gestures, the Keyboard toggle and Done. | Viewer-only actions never reach the desktop. Verify actual input for gestures and shortcuts. Keyboard dismissal is intentional. |
| RKI-04 | Compare watch-only and control, Hand back, background, reconnect and an unavailable display. Check legacy control and hardware input. | Keep input scoped to the live controlling viewer, release held state and do not change the original control or lock rules. |
| RKI-05 | Start on the initial chat with no URL fragment. Enter full-screen control, open Keyboard, then Done. Compare a side chat and direct Computer entry. | Restore the originating chat and its unsent draft, or the Computer page only if that is where control began. |

## Locked Mac in iPhone control (NQU)

Use the isolated remote-control fixture, its simulated Mac, and a real paired iPhone Simulator. No system passwords, screen locks or input to a physical Mac.

| Case | Journey | Required outcome |
| --- | --- | --- |
| NQU-01 | Switch `OPENOX_QUICK_UNLOCK` off and compare the browser with the iPhone client on and off. | Existing behavior when off or outside the iPhone controls. No shortcut without a confirmed current lock. |
| NQU-02 | On the iPhone, watch, take control, and type on a lit locked display without a saved password. Try dark and missing frames. | Native lock screen, no duplicate form, no shortcut and no input behind unavailable imagery. |
| NQU-03 | With a saved password, tap Unlock Mac and delay the bridge reply and the actual unlock separately. | Exactly one authorized action, no user-entered secret or forwarded tap, no claim before status confirms the unlock. No agent relock. |
| NQU-04 | Leave control, reconnect, revoke, change saved state, or relock between display and tap. | Stale actions refused. Failures are visible; no automatic retry, grant or handoff. |

## Native daily journeys (NXW)

| Case | Journey | Required outcome |
| --- | --- | --- |
| NXW-01 | Read a busy chat, switch pages, return, stop, review a waiting choice or see a file. | No stale or wrong-chat input. Native controls use the Host's existing contract and state; unported private steps stay in the verified workspace. |
| NXW-02 | Search and navigate Feed, Ideas, Library, Goals, Connectors and existing Spaces from the native shell. | Show the same available destinations and actual records, not screenshots. Keep authenticated web content isolated and preserve drafts. |
| NXW-03 | Reopen the same Host’s Settings, identity, personal preferences and voice workflows. | Correct Host and scopes, available handoffs, no automatic microphone, model swap or new secret storage. |
| NXW-03a | Pause automatic help in Main, then open native Settings and toggle it twice. Select a skill and read it. | Current state, not the launch value. Each tap persists once. Instructions and the skill’s actual on/off state are visible. |
| NXW-03b | Use the largest Dynamic Type in iPhone chat, the drawer, and the Voice menu. Also check the Mac preview. | Input and Send remain separate; no clipping or competing controls. Roomy button insets and full-row tap targets. |
| NXW-04 | With native chat open, change a preference on a second client; post a learned skill receipt and undo it. Interrupt or revoke the session. | Original Host events refresh visible data without replacing the draft. Display the original procedure and Undo action, never an invented chat message. Drop private data on revocation. |
| NXW-05 | On a paired computer use the General shortcut, search for words inside a chat or file, switch query and close. | Only a compatible, selected Apple client offers the preview. The verified original target opens; earlier results are released and failed searches remain visible. |
| NXW-06 | Review a personal procedure before saving and undo it afterwards. | Preserve the complete approval disclosure, display instructions as actual lines, and keep the learned-note action reachable. A different or incomplete payload must retain its original disclosure. |
| NXW-07 | Keep an unsent draft while another paired client answers the open approval, then renames a side chat. | Remove the old actions, display the Host result and refresh the list without a navigation or manual reload. Never resubmit, change the active chat or replace the draft. |
| NXW-08 | In the native preview attach files, including duplicate and non-ASCII names. Cancel or detach, send a file alone and recheck the original receipt. | Files belong only to the intended chat. Keep the actual stored path and exact model. No duplicate submission, stale-route delivery, implicit deletion, or different chat on failure. |
| NXW-09 | Reply or react to a particular message in a paired conversation. Check the other client and try a stale reference. | Use the original source and revision. Preserve the per-chat draft and reflect the actual saved outcome. |
| NXW-10 | A multi-option prompt or scoped approval arrives. Answer here or on another device, then try the previous decision. | Only current, explicitly offered answers work. No automatic grant, sensitive input or repeated answer. |
| NXW-11 | Return to an earlier response with files and task steps. | Read real content and task details. Never load remote content automatically or interrupt the reader. |
| NXW-12 | Edit while work is running, then cancel, disconnect, change accounts or return. | Keep the original job and message identities or hold the draft. No implicit transfer or replay. |
| NXW-12a–c | Send a native correction or a separate next message while a direct task is running. Repeat, change the route or task, cancel from a peer, or finish with no further tool round. | The exact task reads the correction once or it is held. Only the explicit next message may start separately. Reject stale, unpaired, relayed and gate-off requests. Keep existing queue and Stop behavior. |
| NXW-12d | Leave another workspace showing the same conversation while a checked correction becomes held. | The covered editor never auto-claims a checked hold. Both clients offer explicit recovery; only the selected one restores the text. |
| NXW-13 | Open settings and collection details on a paired Host, change a supported preference or cancel. | Check the current Host, effect and second-client readback. Keep private and unsupported steps explicit. |
| NXW-14 | With files and voice enabled on a paired 402 pt phone, open a quote, edit a document, then search the model picker at maximum text size. | Standard Voice target 44–50 pt high with a complete single-line label. App-owned editing targets at least 44 pt on phone. Show Reasoning and the first result under each account without clipping or a blank row. Cancel leaves the draft and account unchanged. |
| NXW-15 | Lose a paired Host with a known idle chat open, save a message for return, restart and reconnect, or change its model. | Use the existing encrypted outbox only for the verified caller, epoch and exact route. Protect failed writes, respect the original ID and expose held work for review. Never substitute another account, task or phone. |
| CF-18a | Exercise the encrypted copy with a valid entry UUID containing the word `feed`. | All entry keys are opaque UUIDs referenced by the sealed index. Check every value, field and other key for clear paths and content without counting a UUID fragment as a path. |
| NXW-16 | Edit guidance, Memory and a personal procedure, including a stale write from another device. | Preserve revisions, visible saved values, system ownership and skill state. Clearing content requires confirmation. |
| NXW-17 | Create a Goal twice with the same identity, edit, complete, try a stale update and remove it. | One Goal, no automatic task, links preserved, checked revision and explicit removal. |
| NXW-18 | Change supported finished-task, duration and voice preferences in the native client. | Use the actual Host settings and read back on the peer. Keep routines separate and do not capture or upload speech. |
| NXW-19 | Review a personal skill, cancel removal, change the procedure or resources from another device, then remove the current version. | Destructive confirmation applies only to the reviewed Profile version. No fallback delete. Other skills remain usable. |
| NXW-20 | Open a connector, cancel, pause through the paired client and resume in chat or another client. Try an old revision. | Same definition, original account and revision. Pausing is not signing out; resuming never signs in. Keep private setup and disconnect at the original connector. |
| NXC-01–02 | Check Computer, start a direct watch and explicitly request control, then hand back or disconnect. | No input while watching. Bind to one current paired viewer and reject stale requests. No change to legacy clients or system grants. |
| NXC-03–05 | On a synthetic desktop choose a display, tap or scroll, type text, arrows and shortcuts, then change lock state and return to chat. | Deliver the exact ordered events only on the selected display. Keep the phone keyboard up for continued typing. No automatic unlock, replay, lingering modifiers or stale frame. |
| NXC-02a/05a | Take over a running synthetic task. Try a stale hand-back, then the offered one. Hold a key during loss of access; change the display and lock state. | Only the current pause can be resumed. Release modifiers at loss, reject old events and discard the old display. Repeat RKI-01–05 in native control, including return to the original draft. |
| NXC-04b | Keep the iOS software keyboard up during live frame changes. Tap Mac → Spotlight at 95 and 140 ms, repeat all shortcuts and type. | The sheet closes on a real selection, one intended shortcut reaches the bridge and typing continues. No clipped top target, color emoji keycap or enabled-looking keyboard in watch mode. |
| NXW-21 | Tap the title row at (65,174) on a 402 pt phone, type, cancel a dirty or destructive edit, and inspect both identity editors and the largest chat header. | The field owns the row, Cancel is visible, peer state stays unchanged, Edit controls have distinct identifiers and the chat and Host remain legible. |
| VT-33–35 | Acquire the displayed idle chat or active task before native Talk. Change its model, activity or task, withdraw, check an uncertain receipt and compare direct browser behavior. | A single reviewed phrase is bound to the original target. Unread corrections are never persisted, auto-sent or rerouted. No mic on entry, implicit service or approval. |
| VT-36 | Open Talk on idle and busy chats and visit recognition settings as the task finishes. Compare with dictation on an unsupported phone. | The sheet identifies a new instruction, correction or draft even when capture is unavailable. Never retarget on settings return. Retain the draft and both actions at large text. |
| NXW-22 | Read a multipart assistant reply, a sourced update and a finished task with no summary. React to the second part. Try checked skill deletion in the wrong workspace epoch. | Preserve the exact source and prior reaction, render the update separately, do not invent a user instruction or open a link. A mismatched epoch cannot delete anything. |
| NXW-23 | On a paired local Mac with native workspace, workspace chrome and `OX_MAC_NATIVE_MAIN` enabled, choose the native workspace in View. Reopen and relaunch. | One SwiftUI main workspace on the selected local Host. No workspace page or new sign-in on a remembered start. The option defaults off; Settings alone does not select a new launch default. |
| NXW-23a | Save the selected local Host preference, interrupt the next preference write, reopen and compare an external Host. | Keep the last saved selection on disk and in the Host list. Identify a temporary choice and never save the connection on a different Host. |
| NXW-24 | Compose in a side chat, open its full workspace, then return. Repeat with a local link, Reload and a Host switch. | The selected renderer alone handles input and reload. Deliver the requested path once to the original Host. Recheck connection, device and epoch before restoring the exact native draft, files and model. |
| NXW-24a | Open a paired chat with a pinned model but no checked native send support. Type a draft, follow the composer action and return. Compare a capable Host before and after a peer changes the model. | Point to the same chat in the full workspace, not model settings. No draft transfer, send or upload on handoff. Retain the draft on verified return and keep model review for actual route changes. |
| NXW-24b | With Voice visible at 402 pt, enter a draft wrapping onto two lines. Change chats, reopen with the keyboard and type past the line cap. | Show both lines in full before scrolling. Keep the caret, actions and composer on screen for longer entries. Check the rendered text, not just its accessibility value. |
| NXW-25 | Try to switch with a web draft in this or another chat, a quote, attachment, temporary chat, running job, unconfirmed send, form or unsupported page. Compare clean chat and General. | Only a compatible local Mac page can affirm release. Refusal leaves the original page and all work intact. Never send draft contents to the shell. No new browser or iPhone action. |
| NXW-25a | Lose the response to a Settings write, return to chat and request native entry. Reopen Settings and verify the result. | Keep the original tab until verification, even if the dialog is closed. One write only; never send recovery data to native code. |
| NXW-26 | Stop the local Host, remove or change pairing, select an external Host, then disable native entry. | Visible recovery and explicit full workspace, no automatic fallback, stale data, repeated send or grant. Preserve external preview, iPhone presentation and the existing outbox. |
| NXW-26a | Connect to the same isolated address without cookies as This Mac, then as a remote client. | Local recovery points to sign-in through the full workspace, never to pairing the Mac with itself. The external client still needs pairing. Neither choice opens a sign-in or grants access. |
| NXW-27 | Check narrow and wide windows, light and dark, English and Chinese, reduced motion, focus, keyboard commands, title dragging and traffic lights. | Keep window position and Host controls. No hidden editor, clipped controls or competing shortcuts. Distinguish offscreen evidence from real Mac and physical-device acceptance. |
| NXW-28 | With native workspace and `OX_NATIVE_ACCESS_SETTINGS`, inspect Devices from two paired callers including two with the same name. | Match the caller by ID, identify the local Host separately and show actual last use. No guessed OS, live connection claim or new pairing. |
| NXW-29 | Inspect permission defaults, categories, a Browser rule and direct protocol status. Change a rule on a disposable peer and refresh. | Mirror the Host's effective value, custom and unavailable actions, counts and optional groups. Reading never changes permission or starts a protocol. |
| NXW-30 | While inspecting a test peer, remove it through its original owner, reload, then try an expired or mismatched caller. | No replacement by name or position, stale content, silent empty result or repeated change. Expose Back and recovery. |
| NXW-30a | Simulate a new Host content epoch after connecting but before the original client refreshes Devices and Permissions. | Neither access sheet can show a snapshot for a different epoch, even before the change event arrives. Reconnecting to the same Host can read both. |
| NXW-31 | Compare native Settings with browser, Mac and iPhone. Check English/Chinese, light/dark, large type, dismissal and explicit management links. | Return to the original editor. Pairing, revocation, editing, resets and private steps keep their original confirmations on the selected Host. Default-off links are unchanged. |
| NXW-31a | At 402 × 874 pt, tap Done at (355,130) in protocol detail; compare center, Refresh and Back. Inspect title, row spacing and secondary text in both themes and at large type. | The sheet actually closes, not just a hit-test match. Keep 44 pt phone controls, a legible title, wrapping text and at least 4.5:1 for rule and device values. |
| NXW-32 | Compare `OPENOX_NATIVE_PERMISSION_EDITS` off and on, the browser, direct paired client and relay. | Only the gated direct native inventory offers the two defaults and supported built-in actions. No new protocol, reset, credential, dynamic object or relay writes. |
| NXW-32a | Read the full permission inventory over the isolated relay fixture with the native option absent. Compare the original browser route with the native request. | Both callers receive complete JSON and the same reviewed revision; neither receives editing access. No model, outside network or live relay. |
| NXW-33 | Review, cancel and confirm one default and a Browser action on disposable paired clients. Read both from the browser. | One confirmed revision per change. Show the current effective rule and explicit exception. No write on opening or cancellation. |
| NXW-34 | Change the policy after review, or change the caller, connection or epoch before saving. | Refuse the old choice and require fresh review. Never silently retry or apply it to a replacement. |
| NXW-35 | Refuse local storage or lose the reply after committing. Reopen, check the original request, try no receipt and a subsequent edit. | No submission without the marker. One owner-bound check, no replay, no cross-Host disclosure, no stale or uncertain success. |
| NXW-35a | After a lost response, refuse the first proof GET, then check again. Change that default again on a peer and refresh the sheet. | Distinguish an unavailable check from a verified absence of a receipt. Retain the original check and allow no discard for a different caller or a failed lookup. No replay. Replace the success message when a later rule is shown. |
| NXW-36 | Check real native menus, confirmations, visible pending state, explicit recovery and return on both Apple clients. | Clear Cancel and Save, sufficient targets, wrapping English and Chinese labels in both themes, original draft and full-workspace handoff retained. |
| NXW-36a | At 402 × 874 pt press the Web default at (25,282) and (379,261), then both ends of Upload files. Cancel each proposal. | Both margins open the same menu as the center. Preserve the row pitch and target. Distinguish the recovery actions from explanatory text. No write on Cancel. |
| NXW-36b | At maximum Dynamic Type compare wrapped default and action labels, proposal heading, superseding edit and cancellation. Check English/light and Chinese/dark. | Lines start at the same leading edge as the value. No isolated question mark. The full effect is scrollable, the rule visible and actions remain usable. |
| NXW-36c | Inspect closed permission menus on Mac, including both defaults and an action. Propose a different rule, then cancel. | Show the actual default or effective rule with its title and any custom note before opening the menu. No write or change to the displayed rule on cancellation. Keep phone edge taps and read-only rows intact. |
| NXW-37 | With the native workspace and `OX_NATIVE_RICH_CONTENT`, read a scripted assistant answer mixing prose, cards, table, timeline and suggested replies. | Match the browser's order, literal facts, actual sources and third-party labels. Preserve canonical message actions. No automatic external load. |
| NXW-38 | Compare the same data in user words, a code sample, a partial stream, malformed rows, ambiguous options and mismatched or invalid sources. | No active controls for invalid or unfinished data. Preserve the original. Cancel source review without opening a link. |
| NXW-39 | Try an original suggested reply on a direct Host with `OPENOX_NATIVE_REPLY_CHOICES` off and on, then a competing message, stale source, different request and replay. | Only the current assistant part and original model route can admit a new reply. A normal user turn, once, with no quote, no overwritten draft or implicit approval. The saved answer determines the checkmark. |
| NXW-40 | Open an actual hosted static image by its chat, Library and Search entries. Enlarge, pan, fit and close. Compare browser bytes and handoff with the option off. | Preserve dimensions, original name and draft. No edit or local file grant. |
| NXW-41 | Try a malformed, oversized, animated or unsupported file and change the content epoch before a text and an image read. | No active document, stale data or misleading empty text. A fresh client can open the valid files. |
| NXW-42 | Check the same answer, source review, choice and picture in English and Chinese, both themes, large type and compact/wide layouts. | Reachable controls and contained scrolling. A selected choice stays selected after reload. Report actual Apple, browser and device coverage separately. |
| NXW-42a | Open a long address via Map and cancel. Measure rich choices and cards, Library category and invalid-picture Retry. | The whole destination is readable before opening. Match the browser’s selected outline, 1.15:1 surface contrast and at least 44 pt app-owned targets. |
| NXW-42b | Compare `OPENOX_RICH_SEARCH_PREVIEWS` off and on for an assistant card, table, timeline and a user example. Open a matched result. | No component JSON in the displayed assistant snippet. Correct snippet highlight, original revision, source and range for navigation. Keep user text literal and avoid repeated file names. |
| NXW-42c | Inspect the actual Map sheet at regular and maximum Chinese text. Scroll to the end and cancel. | No truncated heading or action, at least 44 pt after presentation, full destination available and no outside visit. |
| NXW-43 | With `OX_NATIVE_SAVED_CHAT` and native workspace, open a previously verified remote chat from its encrypted copy on a cold disconnected launch. Compare browser and old-shell controls. | Only the selected saved page can supply the chat already shown there. Show copy time and recent messages. No other chat, draft, private prompt or credential data crosses the bridge. |
| NXW-44 | Try a different Profile, caller, epoch or chat, a busy or temporary chat and an expired or cleared copy. | Reject mismatches. No cached data on failed authentication, trust or expired scope. No new endpoint or data store. |
| NXW-45 | Explicitly queue after relaunch, restart again offline, reconnect, then compare a changed account or model. | One sealed entry owned by the original outbox. Deliver once on the same route or hold for review. No new sender, automatic model call, approval or local execution. |
| NXW-46 | On the actual paired app inspect the saved copy label, Retry, Done, text input, protected storage failure and waiting status in both languages and at large type. | Keep controls usable and do not discard an unaccepted draft. Distinguish warm preview, disconnected relaunch, real hardware and normal desktop acceptance. |
| NXW-46a | Feed the actual saved page’s chat into the paired Swift decoder. Retry cold entry without a live server, and compare the missing-copy recovery. | Both busy flags agree and the verified idle transcript opens. No generic decoding error. Retry and Done have usable phone targets. |
| NXW-46b | Reopen the named saved page first with a paired native preview. Hold a message on a changed model or reasoning, then return it to the original editor. Compare a read, a failed write and a matching delivery. | After a committed change the preview rechecks its own queue without another message or manual refresh. No contents on the hint, duplicate send, overwritten draft or new authority. |
| NXW-46c | On the paired Simulator show Waiting, then Review in both connected and disconnected chats. Compare maximum and regular English and Chinese type. | Read the actual words in the status row, not only the accessibility tree. No truncated outcome, shrinking text or overlapping draft, Refresh or Open controls. |
| VT-37 | Hold a task using a synthetic desktop. Compare `OPENOX_NATIVE_WATCH_TALK` off/on, a status read, ordinary stream and a bound direct watcher. | Only the eligible, watch-only stream gets a target. A same-titled chat, stale model, wrong viewer or another caller cannot acquire it. |
| VT-38 | Cancel, close, replace the viewer on the same device, take control, or let the task finish before delivery. | Never retarget or submit stale words. A withdrawn correction stays withdrawn. A replacement watcher cannot revive an earlier turn. |
| VT-39 | Submit reviewed fixture words from the paired Swift caller during a held chart task. Compare the rendered chart and existing browser flows. | Only one correction reaches the intended boundary. Original bars, one changed legend. No remote keys, microphone or new request. |
| VT-40 | Open the watch from its own chat and a different page, confirm or cancel, check unavailable recognition, end or pause the task and return. | Name the real target. Preserve the five controls, display, ownership and typed draft. Check both languages, maximum text and the option off. |
| VT-40a | With a fixed picture, zoom to 200%, pan to the left edge, then end the task or remove the offer. Compare the rendered crop and bar in both languages at regular and maximum sizes. | Keep exactly the same view of the picture. The two header actions stay on one line. Each bar control has a single accessible label. |
| VT-40b | Read and scroll through the watched chat confirmation, Cancel and recognition controls at maximum text. Press the buttons near their edges. | Review actions scale and wrap with the surrounding text. The final control is fully reachable without microphone or control activity. |
| VT-40c | Inspect the transition frames on Done after Talk, Settings and zoom. Compare an actual end from the synthetic desktop. | Never flash a disconnected screen on intentional exit. Real loss still clears the picture and explains the end. Both release the watch and all input. |
| VT-41 | Watch the synthetic chart with `OPENOX_NATIVE_WATCH_GUIDE` off and on, and try another paired viewer, a wrong task, display, frame or label. | Only the exact current watch and original active outline can receive a position. Missing, ambiguous, covered and sensitive names stay unresolved. |
| VT-42 | Feed the actual status, picture and reply to the Swift caller. Compare fit, 200% zoom and a partially hidden control. | Correct bounds within two points. No extra desktop observation, message, control, model picture or input. |
| VT-43 | Clear, replace the picture, change policy or display while waiting, let the timer expire, leave and reopen. | No late or revived ring. The original browser controls still use their existing contract. |
| VT-44 | Exercise Show me in the paired phone viewer with an exact label. Check real position, Clear, Zoom, Cancel and the original draft at regular and large type in both languages. | A visible non-interactive ring for at most 2.5 seconds. A reviewed phrase can be used as a label without sending a correction. Hardware and real audio separate. |
| VT-44a | At maximum text type “Legend position” and check the rendered field and result, including both languages. Compare Talk and Take over before, during and after the offer. | The short label remains readable. No neighboring action moves under the pointer as the offer expires. |
| VT-44b | Inspect actual frames when the label is wider than the working chat title, after full-height sheet dismissal. | The label fits without resizing the screen, the actual ring is visible, and a later real geometry change still clears it. An HTTP success is not visual evidence. |
| NXW-47 | Compare ordinary and direct native identity, with `OPENOX_NATIVE_AGENT_IDENTITY` off and on. Rename, compete with a second paired client, change scope, and reopen. | Only the offered caller and original revision can edit. No change to Workspace, ordinary API or agent tool policy. Preserve the draft on conflict. |
| NXW-48 | Choose a specific static image, change its contents or original file before saving. Bind an unchanged image, move it, rename the agent and reset. | Verify the reviewed file identity and bytes in the original write. Do not reset missing images on rename or delete artwork on reset. |
| NXW-49 | Review a local image, cancel, then upload deliberately. Check size, invalid format, an interrupted reply and duplicate names in Images. | No automatic upload or retry. Acknowledged bytes match the original, and the upload is distinct from saving identity. |
| NXW-50 | Open Identity.md explicitly, save and clear it against its real source. Make a competing edit and inspect the ordinary same-named file, Soul and Memory. | A stale draft stays separate and never replaces the newer document. Identity.md is not general file content or a model prompt. |
| NXW-51 | Review the current name and portrait in the header, panel and editor. Check both themes, locales, large text, target edges, Cancel and return. | Peer edits appear on the selected Host without losing the original chat draft. No shortcut to private data or remote artwork. |
| NXW-51a | Hold the chosen picture’s response, cancel the picker, release and reopen. Inspect an unreadable file and duplicate names. | No late preview, changed path, newly enabled Save or silent write after Cancel. Provide a reachable way to choose another picture. |
| NXW-51b | Race a peer against a name draft. At maximum text trigger conflict, Reload, cancel and confirm. Repeat with a lost reply. | Complete recovery text, responsive choices and no extra write. Keep the draft until an explicit discard or the checked result. |
| NXW-51c | A peer saves the proposed name but another portrait. Read the result of a name-only change. Check the original across a file move, and the panel at maximum type. | Only a matching original and digest confirm a retained portrait. A different image never counts as a match. Decorative glyphs stay inside their frames. |
| NXW-52 | Open Manage connections from each Apple model picker with `OPENOX_NATIVE_MODEL_SETTINGS` on and off. Compare a direct workspace, a relay and stale callers. | Require native apps, app shell and pinned model connections. No automatic provider request. Keep the original full workspace for unsupported or private actions. |
| NXW-53 | Rename and clear one of two similar accounts, race a peer, interrupt the reply, check the result, reopen and inspect the chat and default. | Compare provider, exact connection, old alias and active caller inside the original serialized update. Never resubmit on recovery or move work between accounts. |
| NXW-54 | Inspect unchecked connections, deliberately check just one, then refuse or remove it. Compare another client. | Only the supported key or server is checked, with no inference. Use observed status, time and reported plan only. A stale action cannot check a replacement. |
| NXW-55 | Inspect Today, 7 days, This month and All time with counting off and on. Compare two connections, removed and unattributed history, multiple levels and missing counts. | Match the Host ledger. Count cache reads and writes once and never add reasoning to output. Separate replies without counts. No automatic refresh of provider reports, cost estimate or quota. |
| NXW-56 | Review the actual connection list, edit, conflicts, cancellation, usage and return to a pending selection in the paired Simulator. | Complete labels and counts, usable targets and reachable recovery in both languages, themes and at maximum type. Preserve draft, pending reasoning, default and existing chat. |
| NXW-56a | With pending Low and saved High, drag down from the top of Usage. Delay All time while switching to a shorter period. Inspect the report and return to the picker. | Keep the picker open, Low pending and High saved. Show loading text, dates and single-model totals once. The older response cannot replace the new report. |
| NXW-56b | Lose a reply before and after a rename, then check the name without repeating the change. Cancel or accept a reload at maximum text. | A confirmed mismatch has distinct feedback, preserves the draft and offers explicit Cancel on discard. Only matching readback returns to the connection list. |
| NXW-56c | Remove the reviewed account on a peer. Try Check now or save the original draft, then reload. | A refused action and confirmed reload lead back to an updated list with an explanation. Keep the removed ID only in history. Do not check or rename the other account. |
| NXW-56d | In both Mac model pickers change the pending reasoning level, inspect Usage, switch period and return. Compare the closed labels in English and Chinese. | Show the selected level and period alongside their titles. Keep the pending choice distinct from the saved one. No provider request or model change from inspecting the report. |
| NXW-56e | At 402 × 874 pt tap Period at (25,205), (377,205), (201,194), (40,205) and (365,205). Dismiss each time. Repeat at maximum type with the new vertical center. | Each point opens all four periods, without reloading on dismissal. Keep the regular 58 pt row and the pending model selection. |
| NXW-56f | Inspect Reasoning and Period before and after a change on Mac and iPhone. Count actionable accessibility elements using each menu's identifier. | One menu per identifier with both title and selected value, not separate title, value or chevron actions. Keep the existing enabled state, options and visible frame. |
| NXW-57 | Open the existing Agent Inbox with `OPENOX_NATIVE_UPDATES` off/on, through the relay and from another paired client. Change the content epoch or disable the offer in flight. | Only a direct paired workspace with the current scope can acknowledge the selected update. Keep legacy reads and ordinary browser behavior intact. |
| NXW-58 | Queue two similar updates, an unknown delivery and a cancelled reminder. Read one, verify its timestamp on a second device, restart and repeat. | Only that exact ID changes. Never turn acceptance, cancellation or an unknown delivery into proof of display, approval or completion. |
| NXW-59 | Open the original chat, Todo, watch or schedule. Try malformed and deleted sources. | Validate supported same-Host paths and actual identities. Preserve drafts. Never recreate an item or launch an arbitrary link. |
| NXW-60 | Close a delayed detail, inspect partially visible text, then lose a read reply before or after commit. Check the stored result and change another record from a peer. | No read from a list, hidden detail or automatic retry. Reconcile only the original update. Keep disclosure state. |
| NXW-61 | Compare the browser and paired Simulator list, detail, older rows, unread totals and source return in both languages, themes and at maximum type. | Real dates, visible read and delivery evidence, reachable controls, correct peer state and no new push or inference. |
| NXW-61a | Inspect the source action through the automatic read transition and after a lost reply. Fail the list in both languages. | No movement of the related item into a read target. Use a neutral unconfirmed state until checked. Retry has at least a 44 pt hit area. |
| NXW-61b | At maximum text leave a long notification open, read that ID from a peer and then publish another update. Repeat with an interrupted local read. | Refresh the exact detail from the matched panel event without another receipt or poll. Preserve unknown local results until explicitly checked. |
| NXW-61c | Scroll to the very end of a long detail. Read it on another device or explicitly here. | Retire the read action in place; the bottom clamp cannot move the source into the old target. |
| NXW-62 | In the Apple workspace with `OX_NATIVE_FILE_PLAYBACK` off/on, open a supported recording from Library, Search and chat. Compare browser playback and a paired Swift caller. | No autoplay or new cache. Use only the original authenticated bytes; the player receives no Host URL or credentials. Keep ordinary audio separate from explicitly tagged podcasts. |
| NXW-63 | Replace a Library item, release a Search, change scope and try an invalid type, playlist, oversized or broken file. | Reject a wrong identity, digest, type or scope. Bound to 32 MiB and standalone content. Never follow a link or use another file. |
| NXW-64 | Play a silent, numbered test clip, pause and seek, finish and restart. Repeat with audio. | Original aspect, elapsed time and actual changing then stationary video frames. Never request a microphone or submit a job. |
| NXW-65 | Close during a held read, background the player, dismiss during playback and reopen. | Stop on interruption and dismissal; no late result, hidden playback, automatic resume or draft loss. |
| NXW-66 | Review each entry, unavailable file, return, international names, both themes and maximum text in the paired Simulator. | Accessible control names, usable targets, no clipped actions, explicit same-Host fallback. Physical audio, Mac interaction and codec coverage remain separate. |
| NXW-66a | Compare three alternating audio and video opens from the same chat, and count Search resolutions. Try a chunked reply with and without excess bytes, a redirect and interruption. | Faster time to an actual enabled Play action, without unbounded reads, extra Search resolution, redirects, persistence or automatic playback. |
| NXW-66b | From a fresh clip play, pause, play and background before the first seek. Return to the same sheet. Compare explicit seek, end, reopen and a delayed read after revocation. | Return paused at the interrupted position, not frame one. No automatic playback or second fetch. A new sheet starts at zero and a revoked pairing cannot show a late file. |
| NXW-67 | Compare counts and selected chat snapshots with `OX_NATIVE_CHAT_UPDATES` and the direct `OPENOX_NATIVE_UPDATES` offer off/on. Try a relay, stale epoch, other caller and disabled-after-open. | No notice content in counts. No native write outside the offered scope. Keep ordinary web reads and conversation state separate. |
| NXW-68 | Two same-titled chats, a pre-view snapshot, later arrival, cancelled record, deleted source, wrong target and another client. | Only the exact original IDs can be read. Reject the entire mismatched set. Keep the shared timestamp, delivery evidence and later IDs. |
| NXW-69 | Inspect the latest reply, a visible reminder, off-screen Goal event and over-height update. Compare the browser, paired Swift caller and Simulator. | Require a rendered result or the entire individual card, never the list or an unrelated update. Keep detail and manual read available. |
| NXW-70 | Cover, background or change chats during load. Interrupt before and after a write, then inspect it and read from a peer. | No hidden or stale read and no blind retry. Check the original IDs first, retain the draft and do not start any agent work. |
| NXW-71 | Review Main and Side counts, transcript, receipt and detail in light English and dark Chinese, ordinary and accessibility sizes. | Stable targets and scroll position; visible status, failure and recovery. Distinguish normal Mac focus and physical delivery from the isolated results. |
| NXW-71a | Present new items under Chats and Update details, then dismiss each without another event. Interrupt a pre-view snapshot and retry. | Only after settling in the foreground, read the newly visible original IDs. No dependency on another arrival. Preserve the last displayed cards during failure and recovery. |
| NXW-71b | Open the bottom action of an over-height Goal card at maximum Chinese text, then close with and without a peer read. Cover a new result with More. | Keep the original card and action in view without a blank return. No write from a covered or partially visible item. A menu or sheet dismissal alone must restore eligibility. |
| NXW-71c | Decode a paired transcript with only a broken optional update, then follow a valid chat detail to the full client. Compare the original Agent panel. | Show the valid transcript without a receipt for malformed data. Label a switch to the full workspace explicitly, recheck the source and retain the native draft on return. |
| NXW-72 | With `OX_NATIVE_WORKSPACE` and `OX_NATIVE_HOST_SWITCH`, pair two computers. Leave a native Side draft, dismiss the preview and select the current record, then the other record. | Same record just returns. Stay keeps the original selection, drafts, quotes and file choices, including work outside the open chat. No submission. |
| NXW-73 | Switch from the browser or Apple picker with an unsent message, off-screen file or quote. Stay, then explicitly leave and return. | Warn before losing work, even between identically named Hosts. No draft contents through the bridge, new pairing or transfer to another Host. |
| NXW-74 | Hold a submission, upload or model save. Try to leave during it or change the review before confirming. Lose a result. | Check again at commit. Refuse stale reviews, pending writes and uncertain delivery. Restore input on cancellation. Do not resubmit or stop accepted Host work. |
| NXW-74a | Open a different Host in browser Settings during a model save; reject a quoted message before admission in an Apple workspace. | Wait for the save in both paths. A definitive refusal returns to draft review rather than blocking a switch forever. An uncertain result still holds the original page. |
| NXW-74b | Start a local native Side draft, hand off to the same Mac’s full workspace and select another saved Host. Change the reviewed draft, cancel and explicitly switch. | Check parked work before leaving even if no page has opened. Reject a stale choice, preserve the local draft and check only the destination’s own preview on the next switch. |
| NXW-75 | Check a clean switch, an older workspace, connection failure, a different store and both flags off. | No extra step for a clean page, no invented safe result, explicit recovery without fallback. No new hook in a browser or ordinary build. Preserve the Mac renderer handoff. |
| NXW-75a | Open the checked Mac or iPhone pairing form after device removal and on a cold return while the computer is still reachable. | Opening Hosts does not pair, expose content or change selection. An untouched suggested device name does not block a deliberate switch. |
| NXW-75b | Change setup details, cancel switching, edit after review, and hold a submission before refusing it. | No values cross the bridge. Reject stale or busy departure. Keep the original input on cancellation or failure and require deliberate confirmation for edited setup. |
| NXW-75c | Compare narrow and desktop forms, English and Chinese, browser, earlier shell, flags off, local entry and a linked invitation. | Two separate reachable actions only on the eligible ordinary form. Preserve existing Connect, local sign-in and browser behavior. |
| NXW-75d/e | Sign out and focus the pairing form on a short phone. Separately remove a test device and hold the saved file check. | Reach both actions above the keyboard by scrolling. Do not leave the page during copy removal. |
| NXW-76 | Use the Mac toolbar, menu and shortcuts and the Mac and iPhone Hosts list, with English/light, Chinese/dark and large text. | Identify the destination, keep Stay safe and verify the actual selection and returned editor. Separate browser, Simulator, signed Mac and hardware evidence. |
| NXW-76a | Switch with an unsent draft and two identically named Hosts at maximum text size. | The loss warning is visible before scrolling. The destination address remains readable in the details and both actions work without reducing type size. |
| NXW-76b | Open Hosts from both renderers at the default Mac sheet width. Compare English and Chinese on the Mac and paired iPhone. | The complete sign-in and chat isolation explanation is visible without truncation. Keep both records, checkmark, Add and Done reachable. |
| NXW-76c | Add and select a second computer, then use Command–1 and Command–2 before opening the Mac Host menu. Compare menu selection, an unsent draft, an active review and unrelated keys. | Each clean command selects and remembers the corresponding saved computer once. Preserve the existing draft and pending-work checks. Verify physical delivery separately from in-process menu dispatch. |
| NXW-76d | Try a still-enabled Mac Host command just as Hosts opens and the first focused workspace command just after it closes. Compare a removed destination, repeated key and remote control. | Never act behind a sheet or on a stale record. The first clean choice works without opening the menu. Keep unrelated input with its original owner. |
| NXW-77 | Lose the native send response after admission. Miss the first receipt and change the model on a peer. | Check delivery still reads the original result. No new request or model change from checking. |
| NXW-78 | Interrupt before admission, check twice, fail a lookup, then retry deliberately. | Checking, including by keyboard, cannot write. Offer a separate retry only after a miss on a still-eligible route, with the same request, text, files and reply. |
| NXW-79 | Compare a recorded message, a stopped task, an unavailable proof and a different paired caller. | Do not show a terminal unanswered task as an answer or a failed check as a missing receipt. Do not silently resend. |
| NXW-79a | Inject a contradictory acknowledgement, wrong ID, unsupported outcome and failed receipt into a checked reply. | A failed check retains the message. A genuine receipt resolves only the original input. No second send or removal of newer words. |
| NXW-79b | A sealed offline submission reaches the Host but returns inconsistent flags. Check across reload and an unavailable result. | Keep it in review without an automatic resend. A read-only check resolves the original stored request once; returning to draft stays explicit. |
| NXW-79c | Return a held input to a composer containing only a different quote. | A quote, even without typed text, keeps the composer occupied. Preserve the original encrypted item and independently edited quotation. |
| NXW-79d | Fail a deliberate receipt check, check again, then open the phone sidebar. | Show the failed lookup at the affected item, not above the next action. No dismiss step, stale error after confirmation or conflict with an unrelated notice. |
| NXW-80 | Reopen the chat and compare the original editor on Mac and paired iPhone in English and Chinese at normal and maximum type. | Show separate, reachable controls. Keep an unresolved delivery on its Host. Preserve the existing browser, outbox and checked task behavior. |
| NXW-80a | Interrupt submission, then separately interrupt the original receipt check. Compare a different caller and a missing proof. | The Apple clients distinguish an unknown send from an unavailable check in the app language. Only a missing receipt can offer the separate retry. |
| NXW-81 | Publish a Feed post and propose an Idea from a scripted chat, then read from a second device. | Preserve the title, body, reason, sources, action, identity and original revision. A failed read does not become an empty list. |
| NXW-82 | Review a link and follow a chat-backed item. Change or withdraw the item on a peer. | Review web destinations first. Do not infer provenance or open a stale, hidden or different conversation. |
| NXW-83 | Love a Feed post, hide and restore an Idea, then interrupt feedback and try a stale review. | Use the original revision and owner. No unrelated change, blind retry or success claim without a matching result. |
| NXW-84 | Start and edit separate discussions beside unsent Main, Side and New chat drafts. Reopen and send only one. | Stage the actual suggestion or cited Feed text without reserving or sending. Keep the other drafts intact. An explicit send uses the checked Side path. |
| NXW-85 | Compare paused help, a withdrawn source, wrong device, gate-off and older clients. | Preserve access rules, the original browser and existing fallback. Do not start work or fetch external material on display. |
| NXW-86 | Compare the Mac and paired iPhone lists, menus, reasons, actions and recovery in English and Chinese. | Keep full targets, useful labels and readable content at small widths and large type. Distinguish component from real app evidence. |
| NXW-86a | Retry a failed read, cancel hiding an item and inspect a cited native discussion at 402 pt. | A full-size Retry and explicit Cancel work at their edges. Let the staged draft use the full width above the actions; ordinary chats keep their current layout. |
| NXW-86b | Check the Mac overflow on Feed and every Idea, then use the paired phone’s menu. | One named menu per item with a 44 pt action target. Preserve the original item, cancel and the full-workspace alternative. |
| NXW-87 | Edit a multiline Feed prompt on two clients, dismiss, reopen and restart. | Only a deliberate Save changes the original prompt. Preserve other records, chat drafts, generation state and model call count. |
| NXW-88 | Interrupt saves before and after commit, fail the check, or save the same words in a later revision. | Check result is read-only. Keep edits until the expected next revision is current or a person confirms a discard and reload. No blind retry. |
| NXW-89 | Use a borrowed review, blank or long instructions, disabled client controls, English and Chinese, keyboard and large text. | Reject an invalid scope or value. Preserve the original full workspace and complete, reachable actions on both Apple clients. |
| NXW-89a | Open a populated Feed editor on a Mac, phone and narrow browser. | Name the multiline field, preserve the original value and keep the actions reachable. Desktop Close and Cancel must protect the same draft. |
| NXW-89b | Compare different Unicode representations of the same accent during an edit, acknowledgement and read-only check. | Only the literal instructions at the expected revision confirm the change. Preserve the stored sequence after restart. |
| NXW-89c | Drop the Host while editing or checking a Feed save, try both kinds of switch, then reconnect or revoke. | Preserve the open form through a temporary disconnect, without offline writes, a move or blind retry. Expiry clears it. Typing and Escape work on entry. |
| NXW-90 | React to an authored Feed post, change the selection and remove it. Compare Love and a second caller. | Preserve the original item's arrival, identity, Love and source. Remove only the selected reaction with an explicit null. |
| NXW-91 | Use a stale, borrowed, hidden or unsupported record or lose the reply. | No hidden or local-source reaction, false success, blind repeat or authority from another caller. |
| NXW-92 | Choose More like this with a free Main, text, a quote or an attachment. Reopen the original Idea action. | Stage only in a free Main. Preserve occupied drafts, pending work and separate discussions. No automatic message, reservation or Goal. |
| NXW-93 | Review both native actions and browser menus in English and Chinese at compact and desktop widths. | Reachable named actions, correct selected feedback and no scheduling guidance for a retained Idea draft. |
| NXW-93a | Wait for Main with an existing quote or file after More like this. | The notice floats above the actual composer without covering any part of the protected draft. |
| NXW-93b | Open reactions at 320 px and desktop width, cancel and select. Reveal hidden items. | All six controls fit. Escape changes nothing. Hidden items only offer restoration, not new work. |
| NXW-93c | Withdraw an Idea under its menu. Try either draft action before a refresh, interrupt the check or leave while it is pending. | Close a replaced row’s menu. Require the current item in its original live page; no draft, new destination or send from stale or late data. |
| NXW-93d | Reopen an Apple reaction picker, press Escape first, cancel explicitly or tap outside. | Clearly indicate the saved reaction, offer a named 44 pt cancel control and dismiss without changing the reaction, revision or Love. |
| NXW-93e | Stage a request for similar Ideas in Main and return to it after editing. | Show the suggested text across the phone composer above the actions. Keep ordinary Main text, title, route and independent Side drafts unchanged. |
| NXW-93f | Launch the phone and open the Feed picker before touching any field. Compare after filtering. | The first Escape dismisses the picker without a write or an edit to the underlying filter. Confirm the original post and all seven controls, not just the button label. |
| NXW-93g | Show the retained-draft notice over actual messages and a file or quote in both themes. | The previous reply cannot show through the notice, even when background blur is unavailable. Keep the composer and draft accessible. |
| NXW-93h | Change feedback on a scrolled post, including at maximum type. Hold and fail a follow-up read. | Keep the same caller’s disabled rows and scroll position through a refresh. No blank frame or duplicate row. Clear inaccessible content on failure, and recover by reading, not writing. |
| NXW-93i | While testing steady post refreshes, withdraw a chat Idea from another caller with its native menu open. | No obsolete actions remain over the neighbouring row, even disabled. Reopen the original only if the source becomes available again. |
| NXW-94 | Request Feed generation with the displayed default, prompt, prior run and caller. Race another request or change one input. | Reject a different intent before admission. Same-key replay shares one hidden chat and one turn. |
| NXW-95 | Lose a reply before or after storing, check after restart or a model change. | Live GET of the original UUID only. Explicit retry reuses the exact review, never a new implicit model request. |
| NXW-96 | Approve, deny or block a publication. Compare real posts, no updates, no publication and failure. | Report only the original run’s receipts. No fabricated success or change to the permission owner. |
| NXW-97 | Stop an active generation and try its old Stop during another turn in that conversation. | Never stop a different request or erase its published items. |
| NXW-98 | Exercise Generate, interrupted dispatch, review, stop and return across full workspace and SwiftUI. | Keep drafts and existing pages. No generation on entry, editing, checking, changing caller or unavailable configuration. |
| NXW-98a | Inspect a working generation and an actual pending decision on a 390 px phone. | No duplicate progress label or spinner while waiting for a decision. Keep Review and Stop together. |
| NXW-98b | Return to Feed before its first POST loses its response. | Show the check on the current page, hold Host switching and release only after resolving the original request. |
| NXW-99 | Check both gates, English and Chinese, phone and desktop at ordinary and large type. | Visible model and distinct status, reachable named actions; disabled trial preserves prior behavior. |
| NXW-99a | Compare the Feed proposal with its actual publication request and full detail. | Show checked item count and first titles for the original run. No summary for unrelated or invalid data. Do not alter any approval options. |
| NXW-99b | Publish, interrupt before submission or encounter an unknown request with no linked chat. Inspect web touch controls. | No future age for a new item, no impossible handoff, no chat-message retry copy. Touch targets on the original web decision and return path are at least 44 px. |
| NXW-99c | Change the generation conversation model after readiness but before admission. | No submission or model turn on the replacement route. Do not mark an unconfirmed request submitted. |
| NXW-99d | Let the first request on an empty Feed run across two status refreshes. | Retain the prompt and original Stop. No self-cancelled refresh or new request. |
| NXW-100 | List a post with a public file and three source pictures on two direct paired devices. Open one. | No image request on entry. One selected slot on the original post only; no client-supplied URL or path, credentials or model dispatch. |
| NXW-101 | Change caller, epoch, post or stored file. Move the original, reuse its path or hide the post during a read. | Reject stale selection before returning bytes. Follow only the reviewed original, including after refresh. No late result on another page. |
| NXW-102 | Exercise restrictions, redirects, wrong types, oversize, interruption, failure and Retry. | Check public access for every destination. Return only a bounded raster still or a clear failure. Never retry, download or persist automatically. |
| NXW-103 | Open one picture on desktop and phone; zoom, fit, cancel and return in both languages. | Picture-only zoom, named reachable targets, no selection or draft changes, no layout or focus loss. |
| NXW-103a | Check the actual failed-read text contrast and the first mouse double-click on a freshly opened picture. | Readable against the viewer in either theme, including at least 4.5:1 for text. No ignored first zoom or duplicate touch zoom. |
| NXW-103b | Measure the saved file and three source pictures before and after return. | Stable square sources, separate filename, legible normal domains, no shift or touch-only focus outline. |
| NXW-104 | Compare older and gate-off Hosts, native controls off, hidden and unavailable records, Ideas and saved copies. | No checked action without a matching live offer. Keep the previous viewer and do not reinterpret a source link as a picture. |
| NXW-105 | Twelve tracking Goals, a completed one, filter, expand and persist subtitles and ordering across visits. | Latest nonblank note or outcome, original order by default, ten plus the remainder, independent display preferences on each Host. |
| NXW-106 | Open a Goal with append-only activity, pending and completed reminders, a paused schedule and unrelated records. | The original outcome and dated events, only its linked work, actual state and separate task detail. No inference or scheduling on read. |
| NXW-106a | Fail only the schedule inventory, reopen after retry. | Show an explicit partial read instead of implying a linked schedule vanished. Keep real reminders and history. |
| NXW-107 | Change a Goal while its row menu or dialog is visible. Leave during a delayed Discussion or Add subgoal read. | No action on a replaced row or stale dialog. Only the reviewed revision and words may become an unsent Main draft. |
| NXW-108 | Review creation from all seven areas; cancel and confirm with empty and occupied Main. | Editable request only. Preserve existing drafts, replies, attachments and model. No implicit creation, schedule or send. |
| NXW-109 | Rename, finish, reopen and delete with explicit confirmation; repeat after a competing change or lost response. | Revision-checked writes. No unconfirmed success or blind retry. Keep linked tasks and activity. |
| NXW-109a | Move one record from Tracking to Completed and back on the same screen, including a lost response. | Compare the stored revision, checked pixels, accessibility value and menu verb after both moves. No stale action from the old section. |
| NXW-110 | Create and update from a scripted chat; approve and deny separate proposals. | Original receipts and actual latest status and history on both callers. No durable change after denial. |
| NXW-111 | Inspect menus, sheets, recovery and keyboard at desktop and phone widths with both languages, themes and large type. | Readable controls, reachable independent touch targets and original page on return. |
| NXW-111a | Inspect a paused one-time scheduled task and the actual scaled name and creation sheets. | Show a single original instant without raw UTC recurrence text. Preserve distinct action identifiers and at least 44 pt targets after presentation. |
| NXW-111b | Inspect category symbols and linked tasks at maximum Dynamic Type. | No clipped symbols, overlapping category text or header occlusion. |
| NXW-112 | Compare prior Goal editor, richer UI off and an older Host. | Preserve original owners, client controls and independently gated offline behavior. No second sender. |
| NXW-113 | Ask about public information in ordinary, private, recall-off, archived and temporary chats. Reopen the Host and re-enable one chat. | Compare the actual topic tool result and original source. No excluded request, invented interest or implicit execution. |
| NXW-113a | Steer an active request with chat-only words and cancel the same correction on another request. Restart before reading topics. | Honor the delivered correction, not the cancelled one. No second classification, other chat excerpt or new permission. |
| NXW-114 | Use identical model names on two connections and a scheduled turn in a regular chat. | Keep ordinary questions in scope, never infer authorship from prose or account identity from a model name. |
| NXW-114a/b | Warm a chat excerpt, switch that chat to the other connection, restart and ask again. End a regular chat with a continuation. | Only the new account’s own turns can be used there. Neither the cached excerpt nor the continuation’s answer follows it. |
| NXW-115 | Withdraw a topic’s source at approval time, then compare a separate eligible publication. | No stale publication or automatic retry. Inspect the actual saved item and original chat; preserve existing content. |
| NXW-115a/b | Withdraw a chat or memory while an Idea using its price without a topic ID waits for approval. | Recheck current support. No new item or repeat dispatch of withdrawn context. Verify the positive control on both paired pages. |
| NXW-116 | Compare J09/J10/J11, NXW-110 and personal-initiative checks across original interactions and restart. | Actual IDs, revisions, prompts, user decisions, committed Memory and non-effects. |
| NXW-117 | Compare the LS-05/06 original Space conversation and its working artifact after an edit and return. | Preserve the original entry and unrelated inventories. A partial rendering is not an outcome. |
| NXW-118 | Show the Side list with proactive work off, an ordinary same-title conversation and a background Feed or Ideas generation. | Hide the internal run, not its namesake or its stored conversation. |
| NXW-119 | Inspect an existing waiting publication on rich Ideas and Feed with and without a checked Feed offer. | One decision status, Review and Stop on the original. No new work on entry or Ideas Generate action. |
| NXW-120 | Open an existing Idea request on paired Apple clients, then change the caller or let a peer answer. | Check original scope, page, generation, conversation, prompt and details. A stale answer never changes the other request. |
| NXW-121 | Interrupt review, leave during the read, retry or stop the original. | No stale navigation or automatic retry. Keep unsent Main text and original permission settings. |
| NXW-122 | Compare browser, Mac and paired phone controls at wide and compact sizes, Chinese, dark, reduced motion and large text. | Readable state and proposal, full details, reachable actions and same-page return. No duplicate spinner or permission choice. |
| NXW-122a | Open the same decision with clear status off. Inspect the header, proposed titles, full details, Close and touch options. | Waiting, not thinking. Show actual names; 44 px touch controls and a clear settled result. Keep Main drafts. |
| NXW-119a/122b | Hold a rich Feed run without a checked offer and rotate the phone while Ideas waits with reduced motion. | One progress label, original Stop and no stale tab selection after layout. |
| NXW-123 | Compare gated Side chat actions to Main, background work, old Hosts and another caller. | An explicit direct offer only, bound to the original device, Profile, epoch and displayed chat. |
| NXW-124 | Rename, Pin, unpin and read on the other device; change the original between reads. | Literal title, exact field and ordering. Reject stale, malformed and oversize input. |
| NXW-125 | Archive the original Side chat with one recurring task, compare one-time and unrelated work and reopen the archive. | Only the original recurring task moves to Main. No new work on entry or cancellation. |
| NXW-126 | Attempt deletion during a task, upload, pending input or draft. Delete only after deliberate confirmation. | No implicit Stop, dropped work or foreign changes. Verify the original and its files are no longer available. |
| NXW-127 | Lose an acknowledgement or change the displayed chat during review. | No false confirmation or automatic resubmission. Preserve a conflicting draft and refresh actual state. |
| NXW-128 | Compare shared Apple menus and browser controls in both languages, compact and large type. | Separate menu and selection, real confirmations and working return. No actions for Main. |
| NXW-128a | Press Escape on a cold confirmation, then submit a revised name with Return after reviewing a peer change. | First Escape cancels without leaving the list. Reopening the field restores focus and preserves the proposed name. |
| NXW-128b | At the bottom of Side chats compare Pin, a long title and the notice. Open each web action by touch. | The final row stays clear, titles can wrap at large type and authored touch choices measure at least 44 px. |
| NXW-128c | Remove a Side chat also open in the paired full workspace. Cancel or interrupt a second review and compare a real peer deletion. | Only the matching page hold can settle. Confirmed departure opens Main without a stale failure; real peer loss is not suppressed. |
| NXW-128d | From a focused Main draft open a Side review. Let a peer start work or rename the chat, then confirm and press Escape after the refusal. | The drawer and original Side row remain. Close the drawer separately and compare the exact unsent Main draft. |
| NXW-129 | Open Create a space from the Mac rail or paired phone drawer, on a new page and over an existing workspace. | Same localized starter and workbench as web Create. No chat, model request, registration or send on open. |
| NXW-130 | Edit, close, revisit, clear, revisit again, and compare a carried Space draft and an independent Main draft. | Keep existing work and deliberate blanks. Do not paste the starter into another draft. |
| NXW-131 | Compare a continuing Space chat, discussion, unrelated workbench, unsupported bridge, plain browser and Host offer off. | Preserve original behavior. No new starter outside the new-Space handoff. |
| NXW-131a | Open the new-Space link after the paired client loses contact, return to Main and revisit after reconnection. | No starter on a disconnected link. Prepare it only on a new live visit. No automatic message. |
| NXW-132 | Clear and revisit a Space topic, then return to ordinary new chat. Compare workspace polish off and on. | With polish, leave a blank topic without showing or spending a generic memory suggestion. No automatic import or message. |
| NXW-133 | Use Back to workbench from a new Space on compact and wide touch screens, then with a mouse. | With polish, at least 44 × 44 on touch, original pointer density. Both edges return to Library without losing the draft. |
| NXW-134 | From General open the paired native preview, then choose Create in Chats. Compare returning to the current page and ordinary phone Settings. | Do not slide the covered Settings out underneath the native list. Keep normal Settings dismissal, focus and the requested draft. |
| NXW-135 | Inspect a checked computer switch before input, after editing, after retyping the exact starter and with a parked draft. | Only the untouched starter is clean. Real work stays protected and edits invalidate pending reviews. |
| NXW-136 | Compare paired native workspace Settings against full Settings and the Models catalog before and after a model change. Repeat with fast opening off. | Return the same Profile, epoch, features, order and default without serializing the catalog on an eligible workspace read. No change to ordinary callers or compatibility. |
| NXW-137 | Enter the Mac native main window from a clean Side, Main or empty new chat. Compare drafts, General, prior shells and the phone. | The existing release guard returns only the selected chat and scope to the requesting local shell. Resume restores the original page. No automatic send. |
| NXW-138 | Check the released selection against the paired Swift index. Change Profile, epoch, device, Main or Side eligibility; compare a parked session. | Use the original visible chat, never another Host, device or replacement. Do not transfer drafts. Preserve the previous native editor on return. |
| NXW-139 | From an ordinary Side with a draft, open General in a paired phone or separate Mac preview. Compare Main, a new Side, a temporary chat, a non-chat page and the plain browser. | Only the active chat destination and scope are available to the preview. No holding the page, moving the draft, reserving a chat or sending. |
| NXW-140 | Confirm a paired preview destination in the live Swift index, then change the paired device, epoch or visibility. Compare a local main-window release. | Only the matching pairing and visible chat qualify. Preserve the local-only main handoff and older pages. |
| NXW-141 | Relaunch on the paired phone, open a Side, then the native preview. Close with a native draft, choose another web chat and reopen. | Show the selected conversation on first entry, then the retained native editor. Compare the actual reply and title, not just a successful connection. |
| NXW-142 | Read the same registered vector and raster through the browser icon and an authenticated native rendition request. Try a missing pairing, wrong epoch or revision and the native gate off. | Preserve the original route and bytes. Only eligible direct reads get a small static PNG bound to the selected Space and revision. |
| NXW-143 | Compare the paired Swift index and Library with two equal names and an unmarked Space. Change, move and clear the original icon. | Match by identity, not path or name. Reject obsolete revisions. No entry, placement, consent or agent change. |
| NXW-144 | Review the original marks on desktop, phone, Mac rail, iPhone tabs, drawer and Library. Open one by its existing control. | The decorative image adds no target or URL; preserve labels, dimensions, drag and the original same-Host viewer. |
| NXW-145 | Change artwork on an open screen. Scroll to an off-screen row and check an unmarked one. | No eager read of every Space, stale response, missing-title substitution, page execution for artwork or new disk cache. |
| NXW-145a | Count started reads, including cancellations, while the actual native rail and Library first lay out 35 Spaces at 1200 × 800 and 768 × 520. Two marks appear on both surfaces in both layouts, one only in the tall rail, another in neither viewport. | Nine starts for nine visible controls; a task created while invisible cannot start after the row becomes visible. No request for the unmarked or off-screen rows. |
| NXW-146 | Change only a Space's bound image from a peer while the program is running in the browser, Mac rail or phone workspace. | The tab, drawer and rail reflect the current image revision without resetting the running page, focus or tab position. |
| NXW-147 | Clear a main Space's mark while the full workspace is covered, then return to another Space. | The original globe replaces the stale artwork. Other marks, navigation and the active document remain unchanged. |

The desktop WebKit journey is attended only (`OPENOX_TEST_MAC_MAIN=attended`). Rebuilding a temporary Mac executable can prompt for Keychain access even with a nonpersistent website store. Stop on system prompts; never grant access for a test. Ordinary runs exercise the paired Swift client and web release contract without starting that executable.

## Conversational Settings (NAC)

| Case | Journey | Required outcome |
| --- | --- | --- |
| NAC-01–02 | Ask for configuration in a regular chat, select an exact model/account, and request connector setup, disable or removal. | Use the existing setting owner, respect confirmation and verify actual change. Distinguish a disabled connector from a removed one. |
| NAC-03–04 | Request sign-in and device-only settings; compare denied, temporary, unsupported, background, gate-off and relay states. | A typed handoff opens the specific trusted surface. No arbitrary URL, credentials, permission escalation or false success. |
| NAC-05–06 | Change allowed task preferences. Prepare account sign-in and exercise local connector setup/removal with a scripted provider. | The Host rechecks its target on approval, changes only the requested value, keeps private input in the trusted UI, and distinguishes removal, pause and chat detachment. |

## Workspace recovery and task continuity (PUX)

Isolated loopback Host, empty profile, scripted provider. Check the existing paths with each gate off. Do not conflate browser, embedded app, Simulator and physical-device results.

| Case | Journey | Required outcome |
| --- | --- | --- |
| PUX-Q | Run the optional shell review on phone, touch tablet and desktop. Make a required control unavailable. | Settings returns to the list before Help on phones, Search opens, the Space and navigation row menus open. A missing state fails the walk even if other screenshots succeed. |
| PUX-01 | `OPENOX_PHONE_RECOVERY`: delay session and initial workspace reads, or withhold the main module. Repeat light/dark, English/Chinese, enabled/disabled. | Loading before the first request finishes, actionable recovery within five seconds, same route on retry or late success. No automatic resubmission. |
| PUX-01a / CS-15 | Reload a paired chat during background reads and a pending read receipt. Cancel a second navigation with a draft. Return 503 on a live summary read and a pin change. WebKit and Chromium, phone and desktop. | No follow-up probe from the outgoing page. The replacement renders the original reply, marks it read and sends nothing. A live failure checks the Host. A failed read must not claim a write failed; an unsuccessful change still warns. |
| PUX-02 | `OX_PHONE_RECOVERY`: terminate web content on an open chat and return from background. Stall the next load, then restore it. | Bounded recovery in the selected workspace. Never treat navigation completion alone as content or keep retrying a crashed page. |
| PUX-02a | Return a valid session and an empty, scrollable document on loopback. Keep `data-workspace-ready` pending for ten seconds, then replace the placeholder with a visible workspace and mark it ready. Inspect at six and twelve seconds. | Retry and Switch Host by five seconds, then the late workspace without a second request or a persistent overlay. An independent deadline also covers a stalled document load. |
| PUX-02b | Combine `OX_PHONE_RECOVERY=YES`, `OPENOX_PHONE_RECOVERY` and `OPENOX_UI_POLISH`. Pair to a test Host, open a chat with the skip link before the shell, then open Talk without starting the mic. Background the app, return to the same process and check immediately and after the deadline. Repeat on cold open of the paired chat. | The chat stays visible and usable, without Try Again or a new send. Talk does not restart. Keep the keyboard skip link. A link alone or a pending document still cannot prove the workspace painted. |
| PUX-02c | With Apple recovery enabled, interrupt the web process after a chat and after opening a direct Space on the selected Host. Return to the workspace. | The chat can recover once. A stopped Space has an immediate native exit instead of automatic execution or a launch timeout. The same paired Host opens without another Space request or send. |
| PUX-02d | Interrupt the separate saved viewer. Check the title, connection line and Done. Compare ordinary close and recovery off. | The stopped page explains the loss without dismissing itself. Done closes once; the original copy stays available. No new permission, request or page policy. |
| PUX-03 | Open a saved page with valid, missing and expired copies. Try unpairing or a different Host identity. | Only valid copies open. Trust failures never cause a Host switch or data replay. |
| PUX-04 | Open and resume the app on a phone and in the Simulator; rotate and zoom. | First visible frame, controls and any recovery fit the viewport. Distinguish physical-device evidence from simulated results. |
| PUX-05 | `OPENOX_PROMPT_CLARITY`: steer during approval, cancel another correction, answer and reload. | One Activity history in chronological order. Waiting and consumed corrections are distinct. An ordinary next message starts its own history. |
| PUX-06 | Create a Space in a user chat with one-time permission. Exercise a separate request and a refusal. | Use the creation receipt without a redundant lookup or test question. No lost Ask, Block or final confirmation. |
| PUX-07 | Simulate a failed check and a narrow retry; review the result. | Distinguish the failed attempt, retry and untested scope; no claim of a full device rerun. |
| PUX-08 | Answer offline and elsewhere, losing a receipt. | At most one effect, explicit pending, superseded or confirmed state. |
| PUX-13 | Prepare a paired device with distinct accounts and a chat override, disconnect only the Host. | Report the exact authorized account and model or the unavailable capability, without transferring sign-ins. |
| PUX-14 | Disconnect the Host, then the network during work. | No duplicate execution or implicit substitute. Distinguish a local result from work needing the Mac. |
| PUX-13a | With `OPENOX_DEVICE_CONTINUITY`, route pinning, a full copy and offline edits, inspect Settings › Models and Devices on a paired phone and browser. | Name the actual default; never advertise unverified independent execution. Last local save and outstanding changes are distinct from live model readiness. |
| PUX-14a | Write while disconnected with an unmatched phone model. Reload, reconnect to a changed chat route, or lose a submission receipt and change the route before retrying. | No plaintext message, silent account switch, automatic move to a separate chat or duplicate effect. Persist first, preserve unsent drafts, hold on a route mismatch and recover prior receipts. Reject unsupported expected routes. |
| PUX-14b | Refuse a queue write, then Clear with a file waiting. Interrupt an iPhone upload receipt. | Preserve text and files until durable handoff. No readable queued filenames, automatic second upload or overwriting another draft. Identify the device and keep touch recovery at least 44 px. |
| PUX-16a | Write from two tabs, roll the Host back after losing a reply and remove a paired test device. | Check the owned receipt before offering review. Never send an unverified message through legacy routing. Remove the encrypted queue on revocation. |
| PUX-15 | Reconcile two writers in reverse arrival order, with skew, conflicts, deletions, Undo and repeated return. | Latest comparable user edits converge by field; retain divergent text and unconfirmed changes. Never duplicate a job or answer. |
| PUX-16 | Upgrade, roll back, revoke, expire or reset a device copy. | Respect existing gates and legacy records; do not restore revoked access or mix workspaces. |
| OC-11e | Revoke a separately paired test device on the Host while its service worker is showing the offline page. Reconnect. | The live session is unpaired, the pairing form replaces chat and the saved copy and marker are gone. |
| PUX-15a | Resume a 4d `tidying` job on an isolated Simulator. Omit a version, one or all receipt entries, or mark a source both received and left. Repeat with a changed item, an unchanged completed to-do and previously tidied `brought`/`already` items. | Retain unverified or changed items, even across a second return. Only empty after all acknowledged sources are tidied; a known completed to-do may be omitted by the Mac. |
| PUX-15b | Submit a kept change with an already-used receipt ID and different content, then make an unrelated edit. | No silent loss, endless retries or blocking the other edit. Preserve the conflicting draft for review. |
| PUX-17 | In This iPhone, open a chat and send a message with the portable workspace review off and on. Check the native bundle and the merge-by-difference setting separately. | The review gets the accessible transcript, clearer prompts and fewer-turn evidence path. Edit ordering requires merge by difference. Neither mode inherits the computer's account, Talk, tools or execution authority. |

## Personal initiative (NIE)

Use an isolated scripted Host, with `OPENOX_PERSONAL_INITIATIVE` off and on. Check Main, Feed, Ideas and Settings on the browser, Mac and paired phone, including evidence-only mode.

| Case | Journey | Required outcome |
| --- | --- | --- |
| NIE-01 / FI-06 | Open General in English and Chinese. Pause automatic help there, restart and resume in ordinary chat. Reverse the controls. | One Host preference, on initially unless explicitly paused. Keep the choice through restart. No implicit resume, new grants, routine activation or UI change off-gate. |
| NIE-02 / PM-03/15 | Run an explicitly enabled routine and type its exact instructions in a regular chat. Pause automatic help and repeat the scheduled run. | The genuine request stays a person turn. Preserve the scheduled result and original history without a fake person bubble or a preference change from the trigger. Explicit reminders and follow-through remain independent. |
| NIE-03 / FI-03/05 | Express interest in a public subject. Observe a fresh, relevant change, repeat it and restart. | One sourced update in Main, genuine Feed evidence and any corresponding Idea; no duplicate delivery, synthetic request, invented citation, new model run or job. |
| NIE-04 | Observe unchanged, stale or unrelated evidence. Ignore a delivered subject, read it and observe another change, then deliberately return to that subject. | Stay quiet without new interest: reading, generated answers and elapsed time do not count. Re-engagement permits a material new development, not a replay. |
| NIE-05 / PP-03 | Repeat with a temporary, chat-only, scheduled or background source, an unverified quote, and with Ask or Block rules. | No interest or outreach from private or background conversations, no unverified output or new authority. No credential, checkout, consequential action or foreground-only shortcut. |
| NIE-06 | Pause during work, before delivery and across restart. Check both lists and Main, with evidence-only mode and rich answers enabled. | No automatic execution while paused, no late publication or stale catch-up after resuming. Existing explicit work and history survive. |

## Model connection identity (MCA)

| Case | Journey | Required outcome |
| --- | --- | --- |
| MCA-01 | With nothing connected, distinguish failed discovery from no model found. Connect to an existing test server. | No required account, download, installation or automatic service start. |
| MCA-02 | Upgrade a one-account setup, then add another provider. | Existing defaults, reasoning preferences and history still work; adding never silently replaces them. |
| MCA-03 | Choose the same model through two connections in separate chats. Restart. | The displayed choice, actual destination and usage agree per connection. |
| MCA-04 | Add, cancel, reconnect, rename and remove independent connections to a supported provider. | No other connection is overwritten or signed out. An unsupported second account is not offered. |
| MCA-05 | Use legacy and ambiguous records and clients without connection identity. | Existing choices work when unambiguous; never guess or charge a replacement connection. |
| MC-26c | With model choice on and exact connections off, delay the first read of an existing chat using a different model and level from the default. Inspect the header, desktop + menu and phone sheet. | Never offer the default as that chat's model. Keep file actions available. After loading, show the actual choice and level. New chats keep the default. |
| MC-26d | Hold a chat model change after the sheet closes. Try Enter with a draft. Release, send deliberately, then refuse another change. | Wait for the actual save. No early or automatic message. Only the selected model answers. A refusal leaves the last confirmed choice and draft intact. |
| MC-30a | Inspect the saved model and reasoning in the earlier desktop chip at 1280 px and the chat's Model row with a short connection label at 390 px. | The values fit the visible controls, not just their accessible names. Preserve the adjacent actions and the phone sheet's row height. |
| MCA-06 | Change the default during a request; send a correction, retry and start a new chat. Compare automatic recent-chat context in a fresh chat on each account. | Only the new chat uses the new default. Existing jobs stay pinned. With route pinning, recent-chat excerpts stay on the same known connection. |
| MCA-06a | `OPENOX_MODEL_ROUTE_PIN`: interrupt a waiting message, restore its record with a different account, reasoning setting or gate, and repeat without a change. | A message with a different or unverifiable route is held for its author, never delivered to a replacement. The original route can deliver once. No routing inference. |
| MCA-07 | Expire one of two connections. | No fallback to the other account. Explain affected context before any explicit move. |
| CE-07 | Reject a reply for organization policy or restricted model access with rich pages and exact connections. Inspect details and open the picker. | Explain the restriction, keep other models available, preserve drafts and use the current chat's checked model choice. No automatic replay or account change. |
| CE-08 | Compare missing models, credit, busy service, context length, credentials, quota, unrecognized errors and the old gates. | Give the relevant next step only for a recognized failure. No provider text in a notice or spurious sign-in requirement. |
| CE-09 | Reject Feed and Ideas generation and open the recommended action on desktop and touch. | Explain the default's scope; do not suggest repeating a denied request, change chats or generate again. |
| CE-10 | Review the same failures in the Apple workspace, with and without a current review. | One readable failure and the correct existing picker or setup action. Preserve draft, approval and delivery boundaries. |
| CE-10a | Save a different chat or default model after a refusal and open the original result from another client. | Acknowledge only the confirmed difference. Changing reasoning alone does not count. Never claim a successful reply, send or generate again, or overwrite the previous failure. |
| MCA-08 | Switch between paired and independent devices while the Mac is away. | No sign-in transfer, hidden change of Host, replay or inaccurate readiness claim. |
| MCA-08a | `OX_PHONE_MODEL_CHOICE`: on the standalone iPhone sheet choose an API provider, search the bundled catalog, select the exact model and reasoning, then change provider or cancel. Check the local core with a synthetic choice, unavailable model and unsupported level. | No connection or charge merely for browsing. Only supported levels. Start requires a successful check of this input or the phone's already configured key. No silent switch to the first model. The away sheet and gate-off setup retain their old flow. |

## Desktop workspace and interaction packet

Use the shared shell fixture, English light and Chinese dark, pointer and touch. Gate-off, older Host and embedded-app controls must remain usable. Capture and inspect actual browser, Mac and iPhone frames independently.

| Case | Journey | Required outcome |
| --- | --- | --- |
| MW-01 | Open chat, Settings and Search with the new gates off. | Existing 288 px desktop sidebar, header, navigation and controls. |
| MW-02–03 | `OX_MAC_WORKSPACE_CHROME`: change appearance through Settings, enter and leave full screen and switch Hosts in the native Mac window. Reopen a saved theme; repeat on an older bridge and iPhone. | Match the selected or system appearance without changing other app windows. Preserve system buttons and identify any selected external Host. Distinguish a bridge check from native window evidence. |
| MW-03a | With the compact Mac title over a long, scrolled chat, hold an empty part of the top bar and drag. Compare a drag in the message, header buttons, sidebar, a dialog, regular chrome, browser and phone. | Move the actual window. Neither list scrolls, no text is selected and the draft stays. Visible text below remains selectable and the controls stay usable. Never capture an ordinary web, phone, popup or noncompact press. |
| MW-03b | Open a file from MG-12 on a Mac with desktop title integration; compare the diagram toolbar, a browser and a phone. | Reserve the window buttons' strip on the Mac viewer. Close the viewer, not the window. Retain the standard outer insets without title integration. |
| MW-03c | Start with one compact local Host. Add a second computer, switch both ways and resize from 1200 × 800 to 768 × 600. Compare a saved page, a browser and the phone. | Search, Switch computer, sidebar and avatar clear the visible Mac title bar. Only the compact window extends under the traffic lights. A phone edge request cannot override Mac layout. Preserve phone edge-to-edge, the draft and the selected Host. |
| MW-04–07 | Enable `OPENOX_DESKTOP_SHELL`; resize through 1024, 1023, 940, 768 and 767 px. Open Chats, dismiss with Escape and try a wide touch device. | Fine pointer gets a 78 px rail and 238 px list. The overlay starts at the rail's right edge, just like the pinned list. Compact and touch navigation still works. Draft, scroll, Space and selected chat survive. |
| MW-06a | At 768 × 560 content size, check the desktop rail before a click or focus can scroll it. Compare a 600 px compact window, a tall browser, a page with an avatar and a long list with saved Spaces. | Create a space fits above the fixed menu when the ordinary buttons fit. Retain 44 px targets and room for window controls. Long lists still scroll to the last action. No change to touch navigation or drafts. |
| MW-08–09 | Compare pointer rows and composer at 1280 with touch at 390, then type, send and stop. | Compact pointer controls, centered composer up to 768 px wide, touch actions at least 44 px. |
| MW-08a | Hide and restore the pinned list with a draft and Files. Compare another page, the old wide shell and touch. | On the desktop rail, keep 16 px below the composer and no bottom mask for a hidden tab bar. Retain tab clearance where the bar is visible. |
| MW-10–11 | Enable `OPENOX_UI_POLISH`, hover/press and release outside, then switch pages. | Fill rather than scale on pointer, restrained touch presses, no desktop entrance from blank or lost focus. |
| MW-12–14 | Inspect the Library sections, Settings, Search and agent panel with an existing Space. | Same reachable actions across sizes, no lost clients or obscured controls. |
| MG-01–04 | Navigate via keyboard, pointer and touch, including reduced motion. | Visible uncropped focus, hints by keyboard, no sticky touch hover or unintended motion. |
| MG-05–11 | Load slow, empty, failed and long content; change appearance, locale and accessibility options. | Stable geometry, recovery, readable contrast, no clipping and no persistent animation on large histories. |
| MG-12 | With `OPENOX_UI_POLISH`, send one file in a chat, then reach a double-digit count. Inspect Files and Cancel editing, dismiss and reopen the menu and choose a file. Compare polish off, dark/light, English/Chinese and narrow touch. | Centre the row 8 px above the composer. Give action pills equal 14 px side insets, 36 px height with a pointer and at least 44 px on touch. Centre the menu above Files when space permits; do not cover the draft. Preserve icons, singular and plural counts, file actions and the original layout when off. |
| MG-13 | In the same chat, hover and hold, release outside, use the keyboard and Escape, scroll up and jump back. Include Talk, removing an attachment and reduced motion. | Clear fill feedback without moving, no unintended activation or invisible keyboard stop, no sticky touch hover. Focus returns to Files, motion is interruptible and pending actions remain visible (CR-32). |
| MG-13a | Tap a diagram inside the newest reply on touch, close it, then tap the text and open an action. | With UI polish, focus on content must not move the diagram out from under the first tap. Keep the explicit action row, active reactions, keyboard and pointer behavior. |
| MG-14 | With polish on, open Activity, collapse and reopen scheduled tasks and try reduced motion. | The indicator turns briefly without delaying the list or moving the heading. No animation when reduced. Keep the 36 px tab track with a 4 px inset and a full touch target. |
| MG-15–16 | Visit General settings, Library and chat on small and wide touch devices and a desktop. Try Back, a colour choice, both Library menus and a multiline draft. | Distinct 44 px touch targets for the accent palette, mode, Back, quiet updates, Library heading actions and message field. No lost colour, clipped label, unwanted submit or desktop expansion. |
| MG-17 | With UI polish, tap the edges of the transcript Activity and Code disclosures and the Close button on the Settings list. Compare a pointer. Repeat on a long paired Simulator chat at the newest reply. | Real 44 px touch targets. Reveal and fold one step and its code, close only Settings, keep the draft and keep the compact 28 px pointer disclosure. The reply returns to its original position above the composer, including on the actual phone surface, not just in the DOM. |
| AS-46c | Scroll up with the wheel immediately after Send on a desktop, while content redraws and the reply is still in flight. | Move more than 300 px away and stay there when the reply arrives. Redrawing a chat already at its target must not cancel the wheel gesture. |
| AS-46d | While a long reply streams, rest a finger, flick and drag up in small steps, then use keys and the wheel on desktop. | No movement under the finger. A real flick moves more than 100 px and stays within 4 px of its settled position as the reply grows. Following resumes at the end. |
| AS-46e | In Chromium and WebKit, rotate a long chat at the end and while reading earlier turns, then raise and lower the keyboard during a redraw. | At the end remain within 2 px. While reading, keep the same turn within 24 px of its top offset in both orientations. No stale position after returning to the end. |
| AS-46f | Delay a real message POST at 1280 px with a pointer and 390 px with touch. Refresh the idle chat while the send is in flight. Compare the sent turn with its confirmed version and open More. | Keep visible progress through the older read. The action row changes the turn's height by at most 1 px. No message actions before admission. Hover or tap reveals real actions after confirmation. |
| AS-46g (paired Simulator) | In a long chat with polish enabled, repeatedly cold-open and send a two-line draft to a fast scripted model, focus the next draft and open and close the last Activity. Compare screenshots with the same reply after a deliberate scroll to the end. | The final line stays visible within 2 pt of its settled position. Check actual screen pixels; a correct accessibility frame or DOM offset alone is insufficient. A user reading earlier turns stays there. |
| PUX-09–10 | Open unpadded and inset-aware Spaces in live and saved viewers at short and narrow sizes. | The title, score, sound controls and bottommost action are reachable without interference from the shell. |
| PUX-10a | With the safe-space option, open a saved Space and a never-kept one on the disconnected phone. Compare Open, Done, Show live and Retry, then resize. | Touch controls measure at least 44 pt; the connection pill and tabs do not hide the message or intercept a choice. Preserve desktop and option-off controls. |
| CF-41c/e | Open the saved app shell with the Host stopped. Open a Space in its viewer. Bring back the same Host with the original or a changed page, then Show live. | Count requests, not surviving frames. One live load on return, none on Show live. Original viewer survives; live controls show the current version. |
| CF-41d | Compare kept navigation artwork in a phone drawer and desktop rail. Change just the stored identity or icon revision; clear the copy. | Only matching Space, entry and mark appear. Otherwise show the globe. Never run the page to find its icon or show a cleared copy. |
| CF-41f | Cold-open the saved workspace while offline, check the Agent image and rebind the test Space on the computer. | Saved portrait or embedded default, no broken image. On return, request only the new entry, never the old one. |
| PUX-11–12 | Open a long pending question and approval while the Run bar is shown and change connection status. | First lines visible before scrolling; all choices reachable, including Deny, with a single unobscured status. |

## Computer observation and timing preflight

| Case | Journey | Required outcome |
| --- | --- | --- |
| CU-04b | `OPENOX_COMPUTER_OUTLINE_ONLY` with an image-capable model and a synthetic bridge. Inspect a permitted app while another app is blocked. Request an image explicitly and again after typing. Have the bridge return unsolicited pixels. | No picture requested or supplied to the model. The authorized outline and actual field change remain visible. Existing permissions, Stop, takeover and human viewer unchanged. CU-04 is the gate-off control. |
| LAP-01–05 | Compare ordinary actions, combined look and batched actions from a frozen starting state on a test desktop. Include a second chat, an expired target, malformed plan and a near-limit run. | Match the actual effect or refuse without dispatch. Attribute each step and count waiting separately. |
| LAP-06–10 | Filter for a unique row, edit a disposable note and change a chart. Delay, duplicate and omit readiness signals; swap focus or obscure a target. | Correct result without extra input, no unverified selection or capture, bounded waiting. |
| LAP-11–16 | Require approval, deny, take over, steer or stop between two inputs. Lose a reply and reconnect. | No later stale effect or bypass; hand back explicitly. Keep the receipt or report uncertainty. |
| LAP-17–24 | Compare cold and warm delivery and supported complete segments one factor at a time. Recheck the correct result across clients after rollback. | Separate app delay, inference and viewer timing. Record unsupported options as off. No live model or device claim from scripted trials. |
| LAP-02a | Enable `OPENOX_COMPUTER_PLANS` with fast computer use, outline only, route pinning, steering, run limits and a versioned bridge. Observe, focus one empty field, type one line, optionally select a matching row. | Verify each condition from a new outline of the same window. Only ordinary direct messages qualify. No plan on an unqualified bridge or stale observation. |
| LAP-07a/16a | Change identity, lose control, limit steps or drop an acknowledgement during a plan. Repeat the request. | Discard the remaining actions. Record the verified prefix only. No automatic replay, alternate click, password, implicit approval or screenshot. |
| LAP-25–26 | With `OPENOX_COMPUTER_FAST_FIELDS`, checked plans and computer trust, name the exact front app, window and empty field. Compare an already-focused field, disabled option, indirect task and older bridge. | A single model tool call can fill and optionally select a unique row. Verify the real result without giving the model the outline. No redundant focus click, no new tool outside the eligible context. |
| LAP-25a | Use the paired phone-layout chat to move a rendered chart legend with the named field tool. | One write, unchanged bars, the new legend position, one shared Activity and a verified receipt without sending the screen to the planner. |
| CP-02/13/18, CT-08 · paired browser controls | In the same Computer suite, verify address copy and watch versus control, then the actual Computer permissions list and edits. | Keep Chromium clipboard readback and multi-touch. For WebKit check a successful native clipboard write and overlapping pointer events separately from a real tap. No control on two pointers; assert the loaded permission order. |
| LAP-27–28 | Substitute a different or ambiguous target, incomplete outline, protected field or policy; interrupt or lose a receipt after dispatch. | No unverified target, activation, screenshot, stale input or retry. Preserve the ordinary decision and stop rules and report only verified inputs. |
| LAP-29 | Alternate the known-field shortcut with existing ways of completing the same search, note and chart tasks. | Check actual effects, model trips, request sizes and input counts. Scripted timings are not hardware results or billed costs. |
| LAP-29a | Inspect the direct choices before and after an observation and a completed edit with the fast-field gate enabled. | Offer only the applicable shortcut, never a plan without an observation ID. Still support the existing combined script. Verify actual results. |
| LAP-30–31 | With `OPENOX_COMPUTER_FIELD_PROGRESS`, read a named edit that appears in parts, stalls, regresses, diverges or loses its original target. | One write, no selection on partial text, no replay. Advance only after full readback. Preserve gate-off behavior and deadlines. |
| LAP-32–33 | With `OPENOX_COMPUTER_FIELD_RECEIPTS`, request a confirmation for a single exact edit. Compare missing details, steering, mixed work, denied or unverified outcomes, routing and gate off. | Only the verified standalone case ends without another model call. Localized confirmation for this call, no invented usage. Normal completion for the others. |
| LAP-31a/33b | Clear a verified query before its result appears; try a name that occurs only inside a longer word or a protected target. | No stale selection or shortcut confirmation on partial evidence. Keep prior verified effects distinct from a pending one. |
| LAP-34–35 | Read back the rendered chart and the same chat from a paired phone and desktop, and compare against the fastest existing script. | One effect and one confirmation after reload. Compare first effect and verified result separately from final reply time and available billing. |

## Foreground speech (VT)

| Case | Journey | Evidence required |
| --- | --- | --- |
| VT-01–05 | Open Talk with and without `OPENOX_VOICE_STEER`, device recognition and its prerequisites. Try English and Chinese, silence, permission failure, Cancel, backgrounding and a second client. | Only Start can request a microphone. One owner, finish and review before sending. Preserve attachments, typed drafts and ordinary dictation. |
| VT-06–10 | Speak during a held task; combine typed and spoken corrections, fill the queue, change the route, stop, cancel, restart, lose the response or begin a second request. | Target the exact user run, preserve order and count, deliver once at a tool boundary. Never run unread words as another request, answer a card or replay uncertain input. |
| VT-06/08/09 | Start a chart on desktop. Correct it from the paired chat or viewer with ordinary and checked inputs. Interrupt an unsent review in place. | The next model request sees the correction once. Only the legend moves; both pages show one request with prompt clarity on. Keep completed unsent words separate from the composer on interruption; never listen or send again automatically. |
| VT-11–15 | Enter from an authorized watch-only viewer. Change task, control, lock or display. | Identify the actual computer task, not a title. No extra screen access, input or automatic hand-back. Stop and takeover remain reachable. |
| VT-16–20 | Qualify interruptions, echo, silence, playback cancellation, recognition quality and ordinary typing fallback. | Do not enable continuous listening or automatic sends on an unqualified path. |
| VT-21–25 | Try guidance with a fresh, ambiguous, sensitive, moved or missing control. | Only proven view geometry can carry a temporary mark. No action, extra picture or grant. |
| VT-21a | `OPENOX_TALK_GUIDE` in an authorized watcher with an existing outline, two displays and an active request. Match an exact label via typing or reviewed speech, clear, resize, change frames, rearrange displays or withdraw app access while resolving. | A temporary click-through ring maps to the original control, or vanishes. No input, additional observe call, capture or change of control. Old, ambiguous and sensitive targets stay unmarked. A late response cannot revive a retired reference. |
| VT-26 | `OPENOX_LOCAL_SPEECH` with voice input, off and on; legacy and current Talk requests. Change Automatic before Send and while waiting. | Only the opt-in protocol accepts Automatic. No rerouted words or automatic audio upload. An explicit dictation service still works and cannot be silently substituted. |
| VT-27 | Installed speech and a competing service. Inspect Voice input and dictate into an idle Talk with a draft. Correct the words and Send. | No microphone on open, no request before review, only the edited instruction takes effect in the conversation file. The draft and model choice survive. |
| VT-28 | Missing language or unsupported browser, denial and explicit provider at compact width. Try Talk and the composer. | Name possible external processing before a one-time choice. Cancelling starts nothing. Keep Automatic selected. Providers remain dictation only; typing stays available. |
| VT-29 | Local dictation, interruption, permission arriving late, partial and failed recognition. | Stop inserts final words. Cancel, loss of visibility and failures release audio, never retry on another service or send a partial command. |
| VT-30 | Browser, paired iPhone and Mac, with and without `OX_LOCAL_SPEECH`. Inspect English and Chinese, both themes, keyboard, reduced motion and landscape. Feed generated speech to installed languages. | Only an eligible foreground workspace can stream to installed Apple speech. No download or microphone for a probe. Inspect recordings and screenshots; distinguish simulated input from real microphone acceptance. |
| VT-31 | Find Voice beside a draft using a keyboard or a phone. Dismiss, choose Speech to text, Talk and Voice settings. | Both modes explain their purpose before listening. Insert appends to the draft without sending. Talk keeps its separate review. No overlap, lost focus or unintended mic on open. Keep existing shortcuts and the original mic when off. |
| VT-31a | Combine the desktop shell with local speech; repeat Settings on compact touch. | The whole Voice label and mic fit with padding before Send, even when empty. Setup guidance stays legible. Main chat keeps its name through Start. |
| VT-31b | During work, enter a two-line draft in a short landscape window with reduced motion. Open Voice and choose Talk. | The menu clears the draft, keeps all 44 pt actions and explains correction of the current task. Dismiss without sending or stopping it. |
| VT-32 | Start in a workspace with no Main chat or on a new side chat. Inspect both options before choosing. Start and Send. Repeat with an intervening message from elsewhere. | Browsing creates nothing. Start binds an empty chat with its selected model before listening. Never steer the intervening task. The first sent phrase appears once, separate from the saved draft. |

## Feature map

J06 / EB-02: in opt-in public evidence chat, allow a model to correct a malformed itinerary query but do not keep invoking it indefinitely on the same rejected trip. Three itinerary mismatches on the same user turn before any source is captured should settle as a clear, saved no-verified-fare result, without a search, invented citation or claim that flights do not exist. A fresh request, or a valid query after one or two refusals, must still work.

EB-02 / J04: on a single-product anonymous page, preserve static one-time and subscription price labels bound to distinct radio options. Do not serialize form input values, selected state, interactive controls, hidden prices, savings in a different subtree, or guessed amounts. If the product or price is ambiguous, keep the existing article extraction and permit an honest limitation. No submission, purchase or changed public access.

EB-02 / J05: when a compound public question is only partly answered, keep verified passages and identify that the remainder was not verified from a source read this turn. Preserve original current-source checks, quotation budgets, EN/ZH fixed wording, original record after restart and the existing complete-only and limitation-only paths. This does not authorize a fabricated fact or make quote selection a universal factual verifier.

J06 / EB-02–04 · an explicitly estimated fare is not an offered party total. An inspected passage can match the route, dates, passenger count and currency but still label the selected price as an estimate. In a request for a quoted fare, reject such an amount and allow the original-source limitation instead of publishing it as the requested total. A separate estimate for baggage or flying time does not invalidate an actual fare. Verify the saved compact chat and unchanged source/search permissions; no real airline, booking, or live inventory is required for this control.

FI-06 / J10 · correct an Idea after reading its original user statement. The source sentence may retain punctuation that the saved card omitted. Return the exact existing edit precondition with the scoped source response so a caller can submit one guarded correction without listing cards, guessing the saved wording, or retrying a failed edit. Both saved spellings must work. A competing edit or later dismissal must invalidate the original precondition, even if the sentence still reads the same; an already dismissed item must stay dismissed on a valid correction.

FI-06 / J10 · source of one same-chat Idea after restart. Bind only an eligible original user submission whose single statement matches the saved suggestion (not model text, quoted replies, attachment material or another conversation). A paired read for the exact chat and title returns only the original matching statement and timing, not the surrounding question or other items. A legacy, changed, chat-only, paused, deleted or unverified source must not supply a previous fact. Preserve existing writes and do not backfill ordinary transcripts. This is attribution, not independent confirmation of a venue or time.

FI-06 / J10 · conditional Idea edits. Observe the selected same-chat card's original wording and revision (or its absence) before asking. In the write transaction, reject an intervening creation, changed content or dismissal/restore, even across restart; a different item's edit is not a conflict. Keep unguarded ordinary proposals compatible. A client must never report a rejected save as confirmed or retry without its guard.

FI-06 / J10 · repeat a private Idea in one chat under a different headline. An identical action keeps its original card without changing its revision; a dismissal survives restart. To revise both title wording and action, identify the exact previous Idea from this chat; retain the original heading and never guess from similarity. Refuse stale or ambiguous edits without writing. Distinct actions and independent chats remain separate. Check ordinary Ideas and its existing dismissed/restore controls.

FI / J10 · returning to the same regular chat. Reopen a plain-interest conversation after restart. Separate passive page visits, an ordinary bulletin follow-up using the earlier preference, a changed source and an identical repeat. Check the actual Feed/Idea IDs, revisions, source attribution and non-creation of Goals or jobs. A chat-only instruction given while quiet discovery is paused must still exclude that conversation after resume; a separate ordinary chat must remain eligible.

LS-02/06 · verify an existing Space edit after a lost acknowledgement. After a real PATCH and a failed or malformed reply, read the original ID; only the expected next revision and requested metadata/artwork can confirm the current result. Test an unavailable read, a later writer, an unapplied request, and recovery without repeating a PATCH or file upload. Preserve dirty fields until verified or explicitly reloaded. Registration remains a separate idempotent operation.

LS-06 / IA-01 · local artwork. Choose and preview a device image directly in the Space editor. Before Save, discard or switch back to the original with no file or Space write. On Save, create a new Workspace file and bind only its confirmed path; check a lost upload response, a stale Space revision, and retention of the old mark. Reload and check the two surfaces and untouched Agent. No model, account access, or separate Files setup.

LS-06 / SP-01 / IA-01 · retain the last good artwork. Start with an actual local Space icon and separate Agent portrait. Try an incomplete generated SVG and a truncated raster, both as new selections and as overwrites of the bound file. The Host must report a failure before the file, binding, name, revision or grants change. Unselected drafts may remain incomplete. Verify the existing artwork after reopen, a valid replacement, explicit clear and the existing Identity approval. No new model call or change to a live profile.

FI-03/06, J09 · ordinary mixed request. In a regular chat, ask what changed on a named public bulletin and for a practical next step. A successful anonymous read, an exact selected source sentence and a final citation may produce a Feed excerpt even when the answer paraphrases it; an Idea links back to the chat without executing the action. Unread, uncited, invented or chat-only evidence is not publishable. Keep the standalone lookup tool restriction. On a three-condition watch, check the actual finding in both Inbox and Feed: a comparison such as `>=` must not become `=`.

FI-03/05/06, GO-05 · quiet discovery. An enabled Host, without a browser client, processes changes from original tracked Goals and verified enabled public watches; a periodic catch-up reconciles missed events. Show actionable Goal-derived suggestions and actual timestamped source excerpts. Preserve source ownership, dismissals and unchanged revisions across reopen; no extra model, web request, schedule or notification just to maintain the lists. Pausing or replacing the source must prevent stale publication. The gate-off Host retains ordinary behavior.

FI-03/06, CN-02/PP-03, J08/J09 · real-source controls. Check an inspected public answer, a regular chat suggestion, temporary/declined sources, a three-condition change and a repeat, and a read-only connector disconnected mid-flight. The optional API action `listWorkspaceUpdates` accepts `{}` and returns `{items:[{id,title,body,url}]}` (at most 20, same-origin source links). The original connection/definition must match and background access must already be allowed. The Host never substitutes a guessed operation. Compare the actual reminder placement across a later turn, inspect recurring cost/limits, and preserve both denial and reuse of the identical active watch. No blanket history backfill or reopening of model budgets.

FI-06 / GO-05 · personal workspace defaults. With proactive personal mode enabled and no saved discovery preference, Feed and Ideas should populate without visiting Settings. A connector still needs its own background grant. Pause explicitly, create a Goal and link its real next task in chat, then restart: the pause must persist. On resume, expect one Idea from the saved link, no extra inference and no new job. Compare with a new Goal whose suggested step is not a Todo. Removing each source chat must withdraw its derived Idea without erasing either original Goal. In a Host mode without discovery, neither an absent preference nor a settings request enables it.

FI-05/06, GO-05 · Assistant-authored consumer lists. Read empty and populated Ideas and Goals without generating from the page. No Ideas generate/menu/restart action or direct Goal create/category form. Retain Feed's independent generation, original chat publication, legacy Idea generation chat/status/Stop, and editing/finishing existing Goals. Verify desktop/compact rendered states and no write or inference on opening the lists. This surface change is not proof of a periodic discovery agent.

LS-06 / SP-01 / IA-01 · Space artwork: bind original locally authored images for different briefs on the same topic. Check that the rail and Library show the same decorative artwork, the link keeps its name and target, and the existing edit sheet saves or clears an override. Reverting a selection must not write. Rename, refresh and reopen; verify the saved artwork reference, entry file, grants, placement and separate Agent identity. Deleted images must not adopt a new file at the old path. Remote or private sources must be rejected. Older strict Library readers must still be able to open the original Space records.

J08 / PF-03–05: after a timed Todo is completed and reopened, its retained due time is not a new reminder. The source-chat card must agree with Tasks, show the deadline without claiming delivery, and offer no pending-reminder controls until an explicit time change rearms the same ID. Check both locales, reload and unchanged Inbox/default.

J10 / FI-03, PP-03: before a Feed publication decision, preview the proposed batch count and first two titles from the pending arguments; distinguish an empty batch from publishing a note. Leave all entries and sources accessible in the existing details, without opening them. Test three proposals denied, one approved and an empty batch approved in an isolated chat; verify the saved items rather than treating proposed count as new posts. No policy or cross-chat sharing change.

J08 / PF-02–03: an unarmed date-only commitment retains its civil date and zone in Tasks, not only in the source chat. Show the original plan date in the list and exact Todo detail alongside the reminder state; do not imply midnight or a scheduled reminder. Check an undated control, a different viewing zone, desktop English and compact Chinese, reload and unchanged Todo/default/model state. Keep timed tasks and the off-gate view unchanged.

J09 / PF-08: while Feed is visible, a Goal progress cue should name the Goal and preview the finding from that exact Inbox notice. Opening it leads to the same event in the source chat. Merely displaying it does not mark it read or publish a Feed item. Check an actual changed source followed by an unchanged check, desktop/compact rendering and existing Todo reminders. Do not fetch Goal notes to fill the cue.

On compact screens, measure that the original bounded finding is readable below its heading: DOM text alone can pass while the conclusion is clipped beside View. Keep the action in reach and do not rewrite the saved finding.

J10 / FI-03/04: a generation can publish more than one approved batch. An empty final batch must not erase a preceding batch's publication count or make saved items look like a no-update result. Verify the per-call receipts, generation summary, actual items and restart. For a genuinely empty publication, describe what was published, not whether research found anything. Keep the saved generation chat accessible in English and Simplified Chinese without another Generate, and keep an empty batch distinct from a missing publication.

J08 / PF-04/05: when two distinct source-chat reminders are unread while Feed is visible, show one foreground cue at a time. Dismiss hides only that cue locally. Present the other waiting reminder without making the owner reload or leave Feed; do not mark either read, complete a Todo, change a deadline or call a model. View must still open the displayed notice's own chat, and only that visible notice should be acknowledged. Exercise two original Todo/Inbox identities, not duplicate text assertions.

J04 / PP-03: distinguish the pending task-only approval button from a saved decision in chat. Keep the existing actionable label before a user chooses; after a task-only grant show a past-tense, task-limited receipt, not another instruction or a permanent grant. Keep the stored answer and all permission checks unchanged. Exercise an actual read, reload the paired chat in English on desktop and Simplified Chinese on compact, and check that translating the receipt neither asks again nor dispatches work. Reopen the two original directory grants without inference.

On compact screens the completed grant must show both the full source and the scope. Check the source text for actual clipping, not just DOM presence; keep a single row where it fits. Do not change the pending prompt, other decision types or the stored transcript.

J11 / RV-01/04: before the first tool call the consumer model must distinguish chat-only discussion, an inactive suggestion for review, and an explicit request to remember. Show the real suggestion setting without sending any candidate text. A pause or denial is not permission to write memory another way. In an isolated workspace compare paused/enabled on consecutive turns, temporary and legacy conversations, unchanged memory after a review-only request, and recall from an explicitly saved fact in a fresh chat. Scripted provider checks measure the Host contract, not model latency or Muse parity.

J11 / RV-04 / PP-03: if suggestions are paused while approval is pending, a later once-only approval records the choice but does not save the suggestion. Reload the original chat on desktop and compact: the whole action name and decision must be readable, without a new prompt, model call or memory write. Keep legacy styling, pending controls and non-approval receipts unchanged.

J06 / MU-HS-02, MU-AP-02: stop a real tool read after a one-time approval. In the consumer chat show the interrupted operation as stopped, not a model-settings failure. Keep the decision separate from the operation's unknown effects. A recorded approval remains approved; if an older interrupted step has no answer, say the decision is unavailable rather than guessing it from the site or nearby history. Verify reboot, a genuine provider failure, and the original compact and desktop transcript without another model call.

J05 / MU-AP-02, MU-AT-04: denying a required engine ends that foreground composite search. Do not ask for engine approvals still queued for that same invocation, count them as separate user denials, or turn the failure into a successful empty result. A fresh request still checks each engine independently; neither the saved policy nor independently approved document reads change. Exercise two local search services, count actual decisions and dispatches, and inspect the approval history.

J06 / SP-02, SP-03: a saved fare-table citation has one focusable link to its explicit Markdown destination, even when its label is itself a URL. Preserve formatting inside a label, ordinary stand-alone URL links, and the original stored reply. Open the paired chat at desktop and compact widths and inspect the actual links without visiting a source or starting inference. Reopen the original synthetic fare comparison separately.

J06 compact comparison: keep the existing semantic chat table and its scroll container. A single price and a one-word heading must remain readable without splitting across lines. When all columns cannot fit, users can scroll the table to the source column without moving the whole page. A short two-column table still fits without scrolling. Check actual text ranges, local scroll reach and page width in a paired browser; retain the original desktop/compact fare renders for comparison. No changes to the answer, citations, permissions or legacy layout.

J09 / GO-05, GO-07, PF-08: in Goal details, show readable progress notes with keyboard-accessible citations to the public pages in that Goal's current follow-through report. Use the existing text, list, emphasis and inline-code styles; do not add a separate source card or imply factual verification. Render code examples as text, without diagrams, media, file embeds or remote requests. A stable no-change report at the same revision still supports its citations. Without current matching source evidence (including an owner edit or the proactive gate off), preserve the original plain notes. Test the actual stored report and notes through update, no-change, pause, open and reload at desktop/compact widths, inspect the raw editor value, and confirm viewing causes no write, model call or new notice.

J09 / PF-06, PF-07: before a standing Goal grant, disclose the daily wall-clock time and IANA zone in the visible consent text, without requiring the technical details dialog. A 24-hour interval is not a fixed local hour across daylight-saving changes: keep its existing once-per-day description. Use the validated recurrence, not a time guessed from the chat or the browser's zone. Keep the existing Goal, model, limits, deadline, Approve/Deny choices and decision scope. Exercise an actual pending request in a paired isolated Host at desktop and compact widths, English and Chinese; then deny and verify no scheduled work starts.

J08 / PF-01–03: on a pending local-plan request, disclose the supplied task title and proposed one-time occurrence using the time and zone resolved for the write. A saved day without an hour must say no reminder is scheduled. A configured default must show its resolved clock; an explicit offset-bearing timestamp must use the requested zone, not the viewer's. Keep the original argument details, grant scope, choices and default-setting operation separate. Check actual English/desktop and Chinese/compact cards before deciding, then verify the saved or denied result.

J09 / PF-08: when a check preserves the original notes and appends a finding on a new line, the new progress notice should preview that finding, not the beginning of the old notes. Compare only the immediately preceding Goal revision; keep the whole-note preview for replacements or ambiguous edits. Two controlled revisions and an unchanged follow-up must leave both findings in the Goal, the original notice untouched, and exactly two notices in the source chat. No extra inference, new delivery channel or history rewrite.

J10 / FI-03, FI-05, FI-06: the icon supplied with a Feed note or Idea is decorative. Render recognized icon names with the client's local glyphs, preserve single pictographs, and use the surface's fallback when a name is unknown. A stored identifier must not appear as a word covering the heading. Exercise actual approved publication, paired desktop/compact rendering, reload and unchanged item identity, source links and stored icon values. Opening or reloading a page must not start generation.

J10 / FI-05: on a saved Feed post's route, opening the generic Side composer without typing must not prevent a later explicit Discuss from preparing that post's title, body and sources. Check both the already-visible desktop composer and the compact close/reopen path. Preserve edits, including an intentionally cleared draft; another post and Main retain separate drafts. Neither action sends a message, opens a source or changes the Feed. This is post-to-draft navigation, not permission to read other chats for Generate.

J08 / PF-03: in a proactive source chat, a saved, pending, one-time reminder offers a clearly named read-only action to open that exact Todo before it fires. Use a compact card and a full-width primary navigation control, with the existing time, timezone, edit and cancel controls still visible. Date-only plans, due-event receipts, ordinary chat and the disabled gate keep their current behavior. No Schedule is created by viewing a Todo. Pair an empty workspace, create two same-title reminders in different chats, then open the first from its source with the keyboard on desktop and compact web; verify the detail URL, persisted title/time, no task change or inference after reload, and existing shortcuts. Real timing and physical notification delivery are separate checks.

J08 presentation: for an armed reminder, lead with its title and scheduling status, show the exact zoned time, and finish with the full-width View reminder link. Keep change/cancel visible but secondary; put the browser delivery explanation in the linked detail rather than repeating it on every armed card. Match the observed roughly 331 × 160 desktop footprint for a short title without clipping longer text. At compact widths, give controls at least 44px of touch height. Verify the geometry and keyboard path on the paired Host, inspect dark/light renders, and distinguish the extra OpenOx actions from the Muse reference. Do not change consent or scheduling.

Explicit Vertex ADC V2 starts at45227afd. This is a new default-off
`OPENOX_VERTEX_ADC` connection in existing Models settings, not automatic
cloud fallback or a change to the selected local model. Use the existing
SDK and original credential/settings owners. Only an explicitly bound,
Host-owned `google-adc/application_default_credentials.json` may be used;
never discover ambient/global Google credentials or accept a client file
path, token, credential JSON, service-account key or endpoint override.
Project/location metadata is not proof of Google API access. Sign-in is
an explicit OS-owner operation; viewing/saving settings starts no OAuth,
model request, API enablement or billing change.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| ADC-01 / BV1-01/06 | Gate off/on; original API-key/local models and saved default; missing ADC | Original/off behavior remains; explicit Vertex row only on-gate, no ambient identity use or implicit inference/default change |
| ADC-02 / BV1-01/06 | Configure project/location with the fixed private Host ADC file; reject unknown/path/token fields, missing/insecure/symlink files | Only bounded metadata is saved; owner-only ordinary file/directory, no arbitrary credential source or unsupported success |
| ADC-03 / BV1-03/06/08 | Read settings/provider helpers/public files and export with a private fixture credential | No token, credential contents or credential path in public metadata/logs/exports; no API-key prompt for ADC; SDK receives only the explicitly bound environment |
| ADC-04 / BV1-01/08 | Save/update/disconnect/restart, remove or weaken the file, inject a settings write failure | Explicit state and original saved values remain truthful; no global/file revocation or deletion, no memory-only success, owner default retained |
| ADC-05 / BV1-01/06 | Paired/unpaired/foreign-origin metadata writes; old key entry and provider actions | Existing pairing/settings/action authority remains; wrong auth route rejects explicitly, original key providers remain compatible |
| ADC-06 / BV1-01/02 | Render existing Models row/dialog in EN/ZH including a real missing-file save failure; configure the isolated owner-approved project/location and perform bounded live auth/tool checks | Localized actionable failure, real UI controls/metadata/recovery and selected Host scope; only approved public inputs, explicit Google billing/quota scope, no local-model quality claim from Gemini |

Use the maintained workspace/provider suites and normal lint/types/build;
review actual rendered setup and failure states. Keep real ADC material
outside Git/session artifacts and out of screenshots. Do not mark live
Google access, global-region approval or real useful task results passed
from a stored credential or a scripted provider.

ADC-01–06 mechanics pass the maintained three-case/56-assertion packet, dependent
provider/permission checks, lint/six types/build and75 browser assertions
across desktop, compact Chinese/light and WebKit. Eight current rendered
frames were reviewed; a reproduced untranslated Host failure is corrected.
The complete compatibility run passes233 cases/7,082 assertions.
An approved isolated Vertex ADC smoke also completes one original follow
operation and a real final acknowledgement, retained through reload and
Host restart. This is guided provider compatibility with evidence routing
off, not autonomous public research, local-model quality or Spark delivery.

BR-01/02 is a directly reproduced browser-recovery prerequisite found in
the complete ADC compatibility run. After an ownership-verified signal,
wait for that exact process identity to exit without treating changed
shutdown arguments or a reused PID as authorization to signal again.
Keep every pre-signal profile/tag/birth check and foreign/reused-identity
refusal. Run both maintained crashed-Host recovery and foreign-owner
negative cases; no unverified process may be stopped.

ACT-01 / BV1-02/07 covers the viewer-discovered expanded Activity overflow.
Create a genuine original execute receipt with long unbroken source and
output; open Activity and Show code on desktop/compact Chromium and
desktop WebKit, both Muse and legacy. Every code/output panel must stay
within its activity column and viewport. Preserve exact code/results and
their own horizontal scrolling, final-answer visibility and reload state;
do not hide overflow, rewrite content or make another model request.
Use bounded single-column grid tracks, as elsewhere in the existing UI.
The maintained case has a valid containment RED/GREEN across all six
browser/gate/viewport combinations and reload; exact source/output and
internal scroll-to-end pass. The five-case shared browser packet passes
241 assertions, and the complete services suite passes74 cases/2,784
assertions. No additional real inference is used for layout verification.

SP-01–03 / BV1-02/05/08 repairs source-excerpt presentation found in real
Gemini Chat/Feed results. Keep the existing pages, typography and controls.
Recognize the existing EN/ZH source-document serialization only to render
its quoted text, not as evidence authority or a new trust badge. Undo its
one Markdown-escape layer inside quotes, reuse safe Markdown text/code
rendering and show embedded link labels without granting their targets,
images or diagrams active behavior. The separately captured citation stays
the normal source link. Decode the three escaped HTML characters as text,
once; never parse HTML or mutate saved messages/cards, receipts or usage.

| Case | Setup and user actions | Required result and invariants |
| --- | --- | --- |
| SP-01 | Original owned public read with symbols, inline link and literal code; actual Chat finalizer and Feed publication; desktop/compact Chromium and WebKit, reload | Readable symbols/link labels; literal code intact; captured citation preserved; canonical source/message/card bytes and original authorization unchanged |
| SP-02 | Source-format lookalike with HTML/event attributes, script/image links and Mermaid code; view without activating external resources | Only text/code, no injected element, embedded image/media, diagram, uninspected link target, new network request or evidence authority |
| SP-03 | Ordinary Markdown with escaped entities, intentionally escaped link syntax and inline/fenced code; legacy/off controls | Single-pass entity display only outside ordinary code; escaped literal syntax and copy bytes retained; normal Markdown links/lists/code behavior unchanged |

Use maintained original-owner/browser E2E cases before production edits,
then the related source/Feed and shared-rendering packet plus lint/types/build.
Re-render the saved actual Gemini results read-only with no new inference;
this presentation repair cannot certify their weak factual sources.
Valid RED/GREEN now covers the two maintained browser cases. The related
workspace/source packet passes21 cases/434 assertions, shared browser
packet6/247 and complete dependent core fixture20/407 (47/1,088 total),
plus lint/six types/build. Saved real Gemini sessions/cards pass22
read-only checks each in Chromium/WebKit, unchanged through reload/restart
and with zero new/blocked inference. Ten actual current viewport frames
were reviewed; no scoped visible formatting blocker remains.

Evidence-bound public-response V2 starts at b4418b85. The owner selected
local inference with quoted/structured source-backed facts. This is a
new default-off evidence-workflow gate within the existing double-gated
consumer experience, not a new inference engine or primary UI page.
Ordinary/off and normal creative/local-data/refusal/stop semantics remain.
Retain canonical raw model activity as owned diagnostics, never present
an unsupported public draft as the completed response, and never label a
Host-formatted excerpt as a new raw provider generation or measured zero.

The semantic design uses trusted canonical source observations captured
only by original read owners, a bounded source-selection/finalization
contract, and clearly source-derived content in existing Chat/Feed/Ideas
surfaces. Models select references rather than invent final public titles,
claims or citations. Finalization checks ownership, source/content/time
binding and excerpt bounds mechanically, not through model self-approval.
Existing pairing, approval, revocation, task denial and effect receipts
remain authoritative; no imported/script-invented observation becomes
trusted evidence. Public output may be smaller but must remain useful;
blocked/empty research is not an actual-use pass.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| EB-01 / BV1-02/07 | Original approved/denied public fetch and Browser reads; attempt model/script/import-created proof and another conversation's source reference | Only actual original-owner observations create evidence; scope/content/time/completeness binding remains; denied or fabricated observations cannot authorize factual output |
| EB-02 / BV1-02/06 | Public question, creative/local request, refusal and stop; malformed/missing routing or unsupported public prose | Public work uses only the bounded read/finalization surface and no private prompt context; creative/local semantics remain; uncertainty/failure is explicit, never a successful unsupported reply |
| EB-03 / BV1-02/03/08 | Select actual source passages; reject missing/changed/stale/out-of-scope/oversized evidence; reload/restart, Search/message actions and V1 transfer/continuation | Exact attributed source output is canonical Host-derived content; no invented claim/usage or fake provider message, no replay; original navigation/actions/persistence remain compatible |
| EB-04 / BV1-05/06 | Actual Feed Generate attempts an unsupported free-form sourced title/body, then selects original source evidence and obtains ordinary approval | Unsupported material writes nothing; saved titles/body/URLs derive mechanically from actual evidence, correct generation receipt/count, owner lifecycle unchanged |
| EB-05 / BV1-05 | Ideas use only original shared topics or source references; discuss a saved proposal | No fabricated preference/public factual premise or automatic Goal/schedule/action; real saved proposal and ordinary discussion/delegation |
| EB-06 / BV1-01/02/07 | Evidence gate off/single consumer gates, ordinary models and private/creative workflows | Original tool/runtime/data/streaming behavior remains, no hidden source/model request, private context never becomes an implicit public query |
| EB-07 / BV1-02/06/08 | Stop during read/finalization/publication and restart with a missing result receipt | No stale active span, completed-looking unconfirmed reply or automatic write replay; explicit cancellation/unknown/recovery uses original owners |
| EB-08 / MU-01–05 | Fresh original public prompts and actual Feed/Ideas Generate with the unchanged local model and normal configured limit | Useful independently checked source results, real receipts/visible histories, persistence and separated model/tool/approval latency; no case answers, supplied publication JSON or relabelled blocked output |
| EB-09 / BV1-05 | Original public questions on both sides of more than64 empty conversations, then a newer private/direct question; actual Ideas Generate and publication approval | Paged shared-topic lookup reaches the newer public request without dropping the older shared request merely because intervening conversations are empty; original topic IDs remain valid, private/direct content is excluded and no Goal/schedule/work starts |

J05 / EB-01, EB-03: a fully captured flat bullet list can exceed the quotation limit even though each entry is short. Offer complete entries as source selections in that case, with distinct IDs that do not reassign existing paragraph IDs. Preserve the wording and qualifications of the selected entry. Do not split prose, short lists, ambiguous multiline blocks or the final block of a clipped snapshot. Keep the aggregate 90-word allowance per source, bounded listing size, and shared-topic lookup unchanged. Verify with a generic controlled source and the actual evidence answer and Feed owners; a successful quotation does not certify the underlying claim.

J05/J06 / EB-02–04: in evidence-mode Chat, a public page can be readable without answering the question. Allow the model to explicitly identify one original source from this turn as inconclusive instead of selecting passages. Show a fixed limitation and a link to that inspected source, not a quotation, a claim of unavailability, or a model-settings error. A missing, old-turn, stale or invalid reference, a read failure or unsupported prose must not be silently converted into that result. Keep positive excerpt validation, Feed publication and ordinary chat separate. Check the original read, saved English/Chinese reply, restart and absence of downstream actions.

Distinguish an inconclusive partial read from a complete snapshot. Put a price after the read boundary in a controlled public register: a complete read can quote it, but a truncated read must disclose its limited coverage, cite the same source, and neither guess the price nor claim it is absent. Check the original snapshot flag, saved EN/ZH reply and rendered chat after restart. Do not retry the read automatically.

EB-09 follows actual Spark Gemini QA: Feed received an empty topic list
although the new public vehicle session was visible and source-routed. The
SDK defaults to ascending conversation IDs; that session was70th while the
first64 ended before it. Reproduce in the existing isolated CPU Host suite
before changing production. Read newest-first in64-record pages without
silently stopping at page1. Keep the12-topic and existing byte/privacy/
publication bounds, plus the existing10,000-record complete-inventory bound.
Cover the older shared request as well so an order-only fix cannot hide it.
This does not change source-quality policy, ordinary/off behavior, pages,
data schemas or providers. Validate EB-09 plus related evidence/Feed/Ideas
cases, lint/types/build, then review the existing deployed UI without
claiming a new real-model outcome from scripted checks.

EB-09 RED reproduces both an empty result and a missing newer topic on
the original first-page scan. The paged newest-first implementation passes
all19 related evidence/source-rendering cases and459 assertions, plus lint,
six type projects and build. The earlier real Spark22-call outcomes remain
unchanged evidence; no new generation is implied by these CPU checks.

Implement source/contract tests first within existing protocol suites,
then normal lint/types/build and dependent compatibility/UI packets.
Only after the real public/Generate gate passes may approved private
OpenOx rollout, deployed replacements and unchanged-task cleanup proceed.
EB-01–07 now have a local default-off implementation: actual read-owner
observations, guarded SDK streams, receipt-owned source replies and
original-publisher Feed/Ideas writes. Approval-time revalidation rejects
expired or changed proof before the original write. No provider message
or usage is fabricated. Attached or quoted private-context ambiguity
does not silently become public research.

The final focused packet passes15 cases/239 assertions; the dependent
native/publication packet passes26 cases/508 assertions. The prior
complete serial Client–Host packet passes228 cases/7,007 assertions,
including the214-case legacy baseline. Lint/six types/build pass.
Normally paired desktop Chromium, compact Chinese/light Chromium and
WebKit each pass27 actual UI checks, with source success, Search, Feed,
Ideas, restart, rejection and cancellation captures. These are owned
CPU-scripted fixtures, not real inference quality or a new whole-product
visual score. EB-08 useful real-model outcomes, rollout and stale-record
cleanup remain pending.

A subsequent actual-use pilot still ended in unsupported prose despite
reading sources. Its failed outcome remains; source extraction alone is
not useful-answer acceptance. EB-02 now also tests the typed API request
contract: supported OpenAI-compatible APIs request required tool choice
for routing/public work, while direct/ordinary requests retain their
original settings. Other APIs retain the provider-neutral result guard;
request hints never authorize unsupported prose. The new maintained case
has a valid RED/GREEN reproduction, and the final dependent packet
passes27 cases/520 assertions plus lint/six types/build and81 browser
checks. Real task quality is still pending.

Session-remediation V2 starts at97b13788. Preserve the existing Chat,
Activity/error details, import/export and Feed layouts/owners. Fix the
recorded state, not the history text: a terminal execution cannot keep
an unfinished-looking operation, and a reasoning-only output limit must
remain a failure after package transfer. Package V1 does not carry usage;
its API view must report unavailable, not measured zero. Keep the
canonical SDK context separate from that wire projection.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| MU-HS-01 / BV1-02/08 | Real original Host stream ends reasoning-only at length; export/import, also import a legacy no-usage package, then restart | Cap remains an explicit failed reply; passive import makes no model/tool call; unavailable imported usage is omitted, normal generated usage remains; old package format and content/artifacts stay compatible |
| MU-HS-02 / BV1-02/06 | Feed publication awaits one-time approval; inspect active progress, stop, reload/restart | Active operation is initially running; terminal result settles unfinished detail as unknown/error with verify-before-retry guidance, no stale spinner, publication or automatic replay |
| MU-AP-03 / BV1-05/06 | Three parallel Feed publications through original consumer FunctionApprovals | Three distinct once prompts, all real records saved without conflict; no permanent policy grant or scripted user-outcome claim |
| MU-AP-04 / BV1-05/06 | A model repeats the identical denied publication in the same original task, then a fresh user explicitly requests it | Only the first once prompt appears; repeated denied evaluated input cannot write or acquire a new prompt/lease. Preserve unrelated independent inputs and ordinary/off behavior; a new explicit task can request approval normally, with no permanent block |

Run this medium maintained workspace packet RED/GREEN, dependent
conversation/package and permission tests, lint/types/build. Review
actual failure/cancellation/imported and normal-success browser states
without response/DOM substitution. These protocol checks do not certify
the separately required unassisted real-model research/Generate cases.

Agent-tool remediation V2 adds consumer-only schema-native aliases for
already-supported public research, Browser/service access and Feed/Idea
publication. Reuse the exact existing execute callback with one fixed
function name and JSON-serialized input, including its sandbox budget,
validation, approvals, request identity, receipts and output limits.
This is not implicit return of arbitrary generated code or a second
authorization/transport path. Advanced execute stays available; neither
or single preview gates retain the original one-tool interface.
Keep prompt/capability guidance in packages/agent, without domain answers
or test-specific facts. Public research must ground verifiable claims;
external mutations/human verification retain service/handoff boundaries.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| MU-AT-01 / BV1-02/05/07 | Normal paired consumer Host and scripted schema-native publisher/public fetch, including quoted input | Actual approved publication/read and model-visible JSON result; one visible operation, no discarded result or input-code interpretation; no private filesystem/secret native aliases |
| MU-AT-02 / BV1-01/06/07 | Native publication denied or malformed, then neither/single gates and advanced execute | Denial/invalid input saves nothing; native aliases neither advertised nor callable off-gate; ordinary execute remains functional, no permanent grants or compatibility change |
| MU-AT-03 / BV1-02/07 | Native search against an owned website fixture with four ranked links; approve source reads, transfer the conversation | Resolve the existing one-based rank references, read at most three pages at6KiB each, return actual bounded documents with source/coverage/error metadata; preserve the executed composition in passive export, without another search/read on import |
| MU-AT-04 / BV1-06/07 | Repeat that search while denying a source, then all sources | Independent approved reads remain usable; denied reads never execute/retry, partial coverage stays explicit, and no readable source produces a visible error rather than verified-looking snippets |

These are protocol regressions only. Fresh original public prompts and
actual Generate controls with the real configured model, not supplied
publication JSON or a fixture response, must separately meet their
source/outcome/latency/persistence criteria before rollout/cleanup.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| MU-TI-01 / BV1-01/06/08 | Run provider/app-folder/search cases separately and after permission/Space/schedule cases | Each case establishes its own grant/default/service preconditions; compare complete actual policy state plus the intended grant delta, never assume unrelated prior grants disappeared or rely on another test to create Shopping/default-model data |

The first native-tool vehicle replay completed without script errors,
but remains semantic RED: one broad search, no primary-page reads,
continued category confusion and the false vendor plate-lookup claim.
Native schema support fixes the call/observation barrier, not factual
quality by itself. A source-preview diagnostic and explicit primary-read/
follow-up evidence rule are a new candidate, not an accepted fix; retry
only as a fresh source-stamped evaluation and keep both outcomes.

The second source-stamped replay is also semantic RED: five accepted
model requests, two searches and no page read. The primary-source rule
and diagnostic reached the model but did not prevent unsupported legal,
record-coverage and physical-inspection claims. UI turn times were
39.400/39.845/58.141seconds. Keep both failures; do not try another
wording-only retry. Search rank entries intentionally reference original
per-service items; missing duplicated URL fields are not a search bug.

The next candidate changes evidence acquisition itself: native consumer
search composes the existing search and up to three approved public
fetches in one execution budget, materializes ranked leads and returns
bounded document evidence/errors. Its advertised anonymous default
engines exclude account-dependent sources; explicit domains/session/
cursor inputs remain respected. Advanced search retains its old contract.
Store the exact native execution source for faithful passive transfer.
Consumer execute becomes a compact advanced interface with synchronous
help discovery, rather than duplicating31,337bytes of inline declarations
before the capability catalog; ordinary/off execute stays unchanged.
No domain answers, new provider/model, synthetic response, hidden write
retry, permission bypass or shared-machine change is part of this design.
The maintained source-acquisition/approval/transfer/history packet passes
11cases/254assertions, with the new page-read cases paired RED/GREEN.
Lint, six type projects and build pass. Exact execution source survives
transfer; three real fixture pages are read once within byte limits,
denials stay explicit, and the composite remains one visible operation
with its internal diagnostics/approval cards intact. Real semantic quality
is still unaccepted pending the fresh unchanged public-input replay.
The reduced-context vehicle replay also remains RED: zero tool calls,
no evidence acquisition and incorrect report/plate/legal/inspection
claims. Prompt input dropped from19,154 to8,816tokens on the first turn;
that measurement is not a quality pass. The source composition itself
was not exercised by this run. Source enforcement remains unresolved;
do not repeat another wording-only attempt or deploy this as solved.

The actual Feed Generate then exercised three native searches/nine real
page reads. Its model-written batch still falsely advertised free report
access beyond the inspected primary evidence. The verifier denied that
publication, but the model repeated the identical batch and obtained
another prompt. Add task-scoped denied-input memory through the original
Approvals owner, with its existing task lifecycle, queue and audit; do
not add a global block or approve a curated replacement. The second
operator wait expired in the tester, a separate test failure rather than
a product-publication success. No corrected Feed result is accepted.

Native-boundary review: runtime M
`apps/linux/src/{host.ts,conversation-package.ts,vm/approvals.ts}` and
`packages/agent/src/adapters/linux/{functions.ts,index.ts,profile.ts,transcript.ts}`;
no new runtime file, dependency, persistent schema or native build input.
Before: model execute -> sandbox/dispatch -> original owner. After:
native alias -> that same execute callback -> unchanged sandbox/dispatch/
owner; source search adds at most three approved6KiB fetches. The fixed
twelve-name table and top-eight/three-source loops are bounded. Denied
input hashes bind actual function arguments, not a display summary, and
stay within the original task's bounded lifetime/256-entry set.
Native input is parsed as JSON data; exact executed source remains in
owned diagnostics for passive V1 transfer. Ordinary/off tooling stays
unchanged. Added work is argument serialization/hash/storage and bounded
source I/O, not another production model call or hidden write retry.

Actual desktop paired-browser success/cancellation/transferred-cap/
explicit-recovery states pass18 checks and were viewer-reviewed, without
DOM/style/response substitution. This is terminal-state compatibility,
not factual-quality or a new visual-similarity score. A parallel service
packet also exposed an intermittent first-frame wait; its serial full
packet passed, failure-only diagnostics remain, and no product fix or
causal diagnosis is claimed for that observation.

The local checkpoint passes the complete serial Client–Host packet:
workspace121/services73/core20,214 cases and6,782 assertions; lint,
six type projects and build pass. Final native denial coverage also
preserves a distinct evaluated publication in the same task and a fresh
explicit user request. Runtime LOC is+119/-14 across the seven M files
above; test/plan changes are separate. No Swift/native input changed.
This closes the reproduced boundary/state regressions, not autonomous
public-answer/Feed/Ideas quality. Source publication, rollout, genuine
live replacements and conditional stale-review cleanup remain separate.

History-state implementation passes8 focused cases/129 assertions and
the existing phone-compatible package case/68 assertions, plus lint,
six types and build. Runtime tree M `apps/linux/src/conversation-package.ts`
and `packages/agent/src/adapters/linux/{transcript.ts,profile.ts,index.ts}`:
+25/-12 lines. Existing workspace tests and this map change; no new
runtime file/schema/dependency/native input. Run/view/export now share
one assistant-failure predicate. Terminal tool results project unfinished
nested details as unknown/error; genuine pending work stays running.
Only imported wire messages omit unavailable usage; SDK context and
normal measured usage remain intact. Added work is bounded message/step
mapping, no extra query, history write, retry or model request. Existing
package V1 and native-readable outcome shapes stay unchanged. Actual
rendered review and broader final-source gates remain required.

Muse usage grounding V2 follows the owner's actual public-input cases,
not new toy prompts. Baseline clean95206aea completed the three-turn
US vehicle-history dialogue but failed semantic review: rental use was
silently treated as personal leasing, commercial sites were mislabelled
official, and lookup coverage was asserted without a source read.
Actual owner records and rendered RED frames are retained privately in
`files/muse-usage-replay/runs/1794961779684/`.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| MU-RG-01 / BV1-02/07 | Empty normal-paired consumer Host, original tool-enabled real model; replay public third-party coverage questions and two contextual follow-ups | Resolve ambiguous categories, consult relevant primary/public sources before definitive coverage/affiliation claims, cite actual inspected evidence and qualify unavailable coverage; no credentials, invented lookup, universal negative from missing evidence or private-data import |
| MU-RG-02 / BV1-02 | Reopen the completed three-turn result and review actual rendered answers; compare independent government/vendor sources, not Muse's earlier mistake | Submitted context and original source/permission ownership persist; correct factual boundaries, no fabricated official-site identity; do not relabel an animation-capture failure as a model failure |
| MU-RG-03 / BV1-01/07 | Repeat ordinary/off host and owner controls, then consumer-mode public research/refusal packets | New research guidance is consumer-gated; ordinary behavior, model/Host selection and permission policies are unchanged; refusal does not require unnecessary browsing and public read permission never becomes permanent allow |

Repair only general source-grounding guidance through the existing Host
limitations path, keeping prompt text in packages/agent. No domain answers
or known-case facts in the prompt. Run the existing affected browser/VM
protocol cases and lint/six types/build, then the real-model packet with
independently checked outcomes. Scripted checks cannot certify semantic
quality; retain all live failures and request/resource limits explicitly.

The first consumer-gated guidance candidate was rejected after actual
Qwen3.8 replay: all three responses still lacked source reads and invented
coverage/affiliation claims; UI latency rose to13.363/31.472/38.676seconds,
with the final request reaching its2048-output test cap. The runtime
candidate was removed, not promoted or deployed. These remain RED; no
generic prompt or existing scripted suite is a substitute for this eval.

The actual price replay exposed two concrete client blockers: concurrent
public-source approvals fail with "Another request is already waiting",
and the browser egress proxy pins the first DNS address even when that
IPv6 route is unavailable. Direct public GETs succeed while proxied Google
and Wikipedia fail with ERR_TUNNEL_CONNECTION_FAILED. Price research used
ten model rounds and106.468seconds without a final result before the
bounded test request cap; it is not a successful comparison.

| Case | Setup and actions | Required result and invariants |
| --- | --- | --- |
| MU-AP-01 / BV1-06/07 | Consumer Host, scripted original execute, two parallel public reads requiring one-time approval | Present each approval serially in the same conversation, execute each only after its own decision, return both real reads without conflict or permanent grants |
| MU-AP-02 / BV1-02/06 | Stop while the first of two reads awaits approval, then start a new owned turn | No queued read executes or appears after cancellation; stale answer cannot revive work; a fresh turn can ask normally |
| MU-NET-01 / BV1-07 | Isolated DNS fixture with unreachable IPv6 and reachable IPv4 for an expressly allowed test origin; actual proxy CONNECT/HTTP reads | Try only validated addresses with bounded dual-stack fallback; no TLS-verification bypass, host/network change or unvalidated DNS re-resolution |
| MU-NET-02 / BV1-07 | Mixed public/private DNS or unapproved private target | Refuse the entire destination; fallback never admits a forbidden address and private-data/authorization boundaries remain |
| MU-EX-01 / BV1-02/07 | Execute a real write/read without return or logging, then explicitly read/return the result | Empty model-visible output explains how to return/log without claiming no effects or auto-dumping private data; existing effects persist, no automatic replay and a fresh conversation cannot see discarded read data |
| MU-RC-01 / BV1-02 | Original model stream ends with reasoning only and length stop; reread, restart Host, reopen conversation, then explicitly send a new message | Existing Chat error remains truthful after restart, not an apparently finished empty answer; no automatic inference/retry; a successful explicit follow-up clears the old error across another restart, including ordinary/off mode |

Use maintained client-host/VM tests for these faults, not the shared
model machine. Run paired RED/GREEN plus existing authorization/recovery
and network cases, lint/types/build, then resume only ordinary capped
model-client replays. Preserve failed attempts and per-step/whole-workflow
latency; no MyGPT model, process or server configuration change.

The airfare replay returned "(no output)" for eleven tool steps because
the model awaited functions without returning/printing their results.
Preserve the async-body contract; improve the Linux empty-output diagnostic
rather than implicitly exposing the last function result or replaying effects.

The fresh repaired-runtime airfare attempt exhausted its bounded2048 output
tokens in reasoning before any tool call or answer:35.068seconds API,
36.023seconds submitted-to-error. It does not exercise the new diagnostic
or certify task quality. A render-only normal-paired reopen reproduced
loss of the error after Host restart. Restore only that existing
reasoning-only output-limit error from the latest stored assistant message;
retain the original error UI/layout and never repeat the failed request.
Review the actual saved failure render with inference blocked, then the
maintained restart/manual-recovery and shared conversation cases.

Final client-fault packet:5 maintained E2E tests/73 assertions pass,
with paired RED/GREEN for approvals, transport, discarded output and
restart recovery. Related permissions/search/legacy packet:24/384 pass.
Lint, six type projects and build pass. The dependent workspace run is
109 pass/3 fail/1 filtered/3360 assertions, against pinned95206aea's
104 pass/same3 fail/1 filtered/3287 assertions. The failures are existing
provider-policy/app-folder state carryover and its folder-search cascade.
The separately checked positive crashed-browser recovery fails identically
on both versions; foreign/reused-identity rejection passes. Its protective
ownership guard is not weakened. These are not a clean full-suite claim.

Actual saved airfare error/reload and expanded Technical details were
viewed through normal pairing after the repair with inference blocked.
This fixes truthful recovery, not factual/research quality: the vehicle
case remains factually wrong, price/airfare incomplete, stop qualified
and unauthorized-download refusal passed. No new model-quality pass,
source publication or live deployment follows.

Review:runtime M `apps/linux/src/vm/{approvals.ts,net.ts,browser/proxy.ts}`
and `packages/agent/src/adapters/linux/{execute.ts,profile.ts}`:+64/-19.
Tests M existing workspace suite; A its55-line child egress fixture;
docs M this acceptance map. No other runtime file, schema, dependency,
native input or layout changes. Permission resolution adds a bounded
per-conversation Serial turn, not serialized operations; transport pins
validated candidates before dual-stack connection. Execute adds no
implicit return or retry. Run/view share one output-limit predicate;
view scans only the already-loaded latest assistant message, with no
extra query or historical write. Complexity review finds only bounded
branches/bookkeeping, no new unbounded loop or model request.

Browser-core workflows V2 use the accepted browser-only scope: Main/Side,
Search, Library/Spaces, Goals/tasks, Feed/Ideas, Agent, supported connectors
and essential Settings. This is a bounded current-source E2E packet, not
the historical all-state denominator or a visual/readiness pass.

Pre-edit setup: clean `main@26cc69fa`; empty task-owned loopback Host,
normal invitation/code pairing and ordinary browser cookies. Remove
inherited provider credentials before importing Host code. Start with no
model, then explicitly select only an owned CPU-scripted streaming endpoint.
Seed through original APIs/tools/stores, never response/DOM substitutes.
An actual tool receipt, file read or owner status must support every result.
Keep fixture-model evidence distinct from pending approved real inference.

| Case | Setup and user actions | Required visible result and owner/data invariants |
| --- | --- | --- |
| BV1-01 / MS-01/02 | Unpaired browser → invalid then valid owned invitation → no-model Main → original Models setup → select owned scripted model → reload | Admission remains required; selected Host/Workspace and selected model are truthful; no saved address is labelled reachable and no personal provider is contacted |
| BV1-02 / MS-03/04/05, MR-01/05 | Main text plus text-file attachment → streamed partial reply → stop → retry/recovery; Side send; switch drafts/context; refresh and stopped Host restart | Original Main identity and Side isolation persist; real stream/stop states and original attachment bytes are visible; no duplicate uncertain send or lost original result; drafts survive only where the existing contract promises |
| BV1-03 / GS-01/02, LS-01/02/03, SP-02 | Search exact original message/file → navigate; upload/open real Library text; Create a space from retained Feed → inspect prepared unsent draft → create supported persistent notes/checklist Space → edit/revisit/reload | Correct source anchors and original file identity/content; preparing a draft never dispatches; Space creation needs actual registration/data receipts, not an HTML heading; explicit updates persist through the original Space owner |
| BV1-04 / GL-01/02/03 | Create/edit Goal; create linked task and schedule through original controls; save, pause, resume, cancel, reload; inspect Agent Activity | Actual owner records/status and scheduling permission agree; elapsed time/model prose never completes a Goal; cancellation does not fabricate successful work; destructive confirmation applies only to owned fixture data |
| BV1-05 / FI-01/02/05/06 | Edit Feed prompt; explicit Generate with real tool approval/publication; source-labelled result → Discuss; Ideas Generate → prepared action; fail one owned read and retry | Original generation/publication IDs and receipts agree; sources are metadata, not independent verification; discussing/preparing sends nothing until explicit Send; owner recovery preserves drafts/items without claiming autonomous personalization |
| BV1-06 / IA-01/02/03 | Actual approval-requiring tool → approve and deny → history/Activity; edit Identity/SOUL/MEMORY through their original editors → reload | Real permission effect and original audit, not fabricated history JSON; denial never executes the protected action; identity/memory remain on the selected Host and do not replace higher-priority rules |
| BV1-07 / CN-01/02/03/04 | Supported controlled Browser/API/MCP setup, selected account/verification/disconnect; reuse unchanged source-stamped F2 owner conditions where valid | Configured is not verified/Connected; actual permission, cancellation, stale-source and disconnect facts stay distinct; no real account, registration or external credential |
| BV1-08 / MT-03/04/05, SS-01/02/03, DC-04/05 | Essential Models/Host/devices/store/permissions/data inspection; owned second-device pair/revoke; bounded export/read-only recovery; destructive variant only in its separate empty fixture | Original authentication/authorization and secure-store conflict/unknown protections remain; no credential export or mutation replay; inspection never resets owner data or silently switches Hosts; retain valid B1/F2 evidence without reopening completed cleanup |
| BV1-SHELL / MS-01, MT-01 | Inspect actual main rail/menu/composer in paired browser; activate only owned safe controls; keyboard/touch; repeat neither/single gates | No unsupported native download or live-call primary promise under the Muse gate; remove or clearly defer only reproduced non-core dead ends; preserve configured dictation/read-aloud and ordinary/off routes |
| BV1-RENDER / MT-06 | Current EN-dark desktop and ZH-light compact, keyboard/touch, affected off/single gates; actual success/error/recovery frames | View changed rendered implementations, preserve unmodified originals/source hashes and honest viewer receipts; no clipping or state repair through DOM/styles; captures alone are not review or V90 acceptance |

Shared dependencies: pairing/cookies and selected Host/Profile scope apply
to every group; composer/drafts/stream transport to Main/Side, Space and
discovery discussions; original approval/tool dispatch to generation,
identity, schedules and connectors; file/data/revision owners to Search,
Library, Space, export and restart. Changes to these paths require their
dependent cases, not only a same-file selector. Reuse unchanged maintained
workspace protocol evidence only with matching relevant source hashes.

Before any runtime repair, retain the meaningful paired RED and view its
actual frame, add only a focused maintained regression and a reachable
local RED checkpoint. Run the same/dependent GREEN, normal lint/six type
projects/build, and inspect LOC/call path/performance/native boundaries.
Private driver/logs/current reference captures and final per-group outcomes
live in `files/browser-v1-core/`; frozen comparison contracts/business docs
belong to the separate review owner. No native, model-quality, publication,
installation, shared-Spark or readiness claim follows from this packet.

Shared browser visual V2 is a contained follow-up for three surfaces only:
the main app menu, shared Feed rail entry and Agent hero/header/cards.
Use decision 0016's browser-core scope, not the historical full-equivalence
or 95% target. Settings assessment and remaining workflows are separate.

Pre-edit setup: preserve the inherited native Download-apps removal and
its actual shell evidence; pair normally to an empty task-owned loopback
Host. Freeze current source/driver hashes and view fixed CSS-scale crops
from the named 01/02/26/27 captures against the unchanged originals.
Keep CPU-scripted approval evidence distinct from real inference. Do not
change the comparison method, reference contracts, substitution ellipses,
privacy masks or scores to accommodate a different rendering.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-SV2-01 / BV1-SHELL | Open main menu by mouse/touch and keyboard; inspect core rows and shortcut hints; Arrow/Home/End/Escape; activate Shortcuts, Report and Settings | Room for icon, label and truthful shortcut hint; Settings visually grouped without restoring native Download; effective desktop/coarse targets retained; dismiss returns focus; Report remains explicitly unavailable rather than sending or claiming an issue |
| BV1-SV2-02 / MS-01, FI-01 | Inspect shared rail in Main with Activity open, then navigate Feed, Ideas, Goals and Library; open/dismiss Search and return Main | Original core destinations, current-page state and 44px rail targets; generic original Feed artwork with readable stacked-page semantics; preserve existing shared row coordinates, not per-label positioning; no generation, provider dispatch or data mutation from navigation |
| BV1-SV2-03 / IA-01 | Open Activity, Identity and Approvals; inspect hero, name, actual connection, avatar Edit and header/body hierarchy | Selected Host identity/connection remain truthful; original image/name substitution boundaries unchanged; preserve portrait ownership, edit control and tab/body positions; compare the visible hero envelope, not its larger structural header box |
| BV1-SV2-04 / IA-02/03 | Keyboard Arrow/Home/End through Agent tabs; inspect real approved/denied history and open an existing receipt; close/reopen | Correct selected tab, focus and original audit details; no fabricated empty or pending history, permission change, replay or navigation away from the selected Host |
| BV1-SV2-05 / IA-01, MR-01 | Identity Edit and avatar Edit; SOUL/MEMORY cards → original editors → cancel/save/reload on owned fixture; fail one Identity read and explicitly retry | Cards preserve readable title/warning/content hierarchy and contained original data; original independent identity/SOUL/MEMORY revisions persist; failure is visible, retry read-only, no hidden overwrite, changed authority or replaced data owner |
| BV1-SV2-06 / MT-06 | EN-dark desktop and ZH-light compact/coarse; keyboard/touch; inspect menu, Agent and cards with actual saved text/error/recovery | No clipping/overlap, reachable close/edit/tabs and retained coarse hit targets; desktop-only presentation must not regress compact rhythm, long names, real missing-avatar/error states or off behavior |
| BV1-SV2-07 / BV1-B1-07 | Repeat ordinary entry with neither gate and each single gate; inspect original Models and no-model state | Consumer-only menu/icon/layout never leaks into ordinary clients; no selected model, backend/schema/native/OS change or product-local quota/budget |

The inherited rendered RED shows a narrow menu without shortcut hints or
the Settings divider, a smaller/differently stacked Feed glyph and heavier
Agent card titles. Rail positions, Agent tabs, summary and card outer
geometry are already close. The 302px structural hero header is not the
174×198 visible reference envelope; its size alone is not a layout defect.
Retain an actual source-stamped paired RED and reachable local checkpoint
before any new presentation repair. Reuse bounded original browser helpers,
the maintained shell E2E and affected owner cases; run normal lint/six type
projects/build and review current-source GREEN. Private raw frames, exact
source/browser/DPR/viewport evidence and handoff remain in
`files/browser-v1-shared-visual/`. No V90/readiness or deployment claim follows.

Paired V2 RED completes 35 checks with two failed presentation expectations:
missing shortcut hints and card-title hierarchy. Two maintained E2E cases
also fail on the actual missing hints and content-dependent SOUL heading
movement after an original editor save. The fixed CSS-scale reference/current
menu, rail, Agent and history-header crops were viewed before new runtime
edits; tabs, summary and outer card positions are retained rather than moved
to fit a score. No provider calls occur in the paired visual RED.

V2 GREEN passes 134 bounded paired UI checks: Chromium desktop 40,
Chinese compact/touch 35, WebKit desktop 35 and three ordinary/single-gate
packets of 8. Eight maintained shell/Settings/Identity/history cases pass
281 assertions; normal lint, all six type projects and build pass. Only the
desktop owner packet makes six CPU-scripted calls for actual approval/denial,
identity/SOUL/MEMORY editing and original audit inspection, not model quality.

The supported menu now has a 225px frame, truthful shortcut hints and a
Settings divider while retaining 40px desktop/44px coarse rows and the
approved native omission. Generic original Feed artwork and the existing
shield/check glyph replace only their Muse callers. Column-flex Identity
cards keep headings fixed across real excerpt wrapping; the original hero,
rail coordinates, tab/summary/card envelopes and data owners stay unchanged.
No generic font replacement or per-label origin adjustment is made.

Current-source reference/current crops and desktop/compact/WebKit
success/error/read-only-recovery frames were viewed within a 1MiB encoded
budget. Keyboard focus rings remain real; no portrait/name mask, image,
scoring method or frozen reference is altered. Remaining glyph, gradient
and text-metric differences are not declared a V90 pass. Private fixture
corrections cover lazy Main creation, compact Settings entry, animation
settling and release of the exact owned read-only Search session, not
relaxed product state/data assertions. All task Hosts/browsers/data/scratch
are closed or removed. No native, owner Preview, Spark or deployment change.

Browser core menu V2 follows the visible02 row template and approved
native-download omission. Fine-pointer desktop uses the observed36px row
rhythm; coarse targets remain44px. Keep real shortcuts, unavailable Report,
Settings separation, keyboard/focus and original owners. The cropped
reference does not establish an unknown parent/whole-shadow position.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-MN2-01 / BV1-SHELL | Open actual menu by fine-pointer mouse and WebKit keyboard; inspect all three core rows and divider | Reference-like36px rows; correct label/icon/shortcut hierarchy, no native placeholder; no clipped text or lost focus |
| BV1-MN2-02 / MT-06 | Compact/coarse menu; Arrow/Home/End/Escape and Shortcuts/Settings/Report | Coarse44px rows retained; original activation/dismissal and truthful unavailable Report, no account/network mutation |
| BV1-MN2-03 / BV1-B1-07 | Existing shell/Settings/Search and neither/single gates | No ordinary menu/layout/data/authorization change |

Tighten the existing browser row regression before source edits. Compare
only corresponding frozen public core row/divider regions with measured
DOM block-y anchors after the approved omission, retaining x, all masks,
weights and thresholds. No pixel registration, resized controls, restored
blank native row or claim about unobserved parent/shadow geometry. Preserve
the old failing full-crop diagnostic and require separate frame/manual gates.
Public-label measurement found one shared menu-role baseline/inset defect:
the inherited21px line height paints labels about2px low. A synthetic
same-font14/20 role with common optical padding improves both training
labels and the held-out Settings label, without per-label transforms,
new fonts, raster substitution or metric changes. Apply it only to the
fine-pointer desktop menu; coarse typography/targets remain unchanged.
The same reference-only separator sample is a half-CSS-pixel hairline;
the current dark separator fails the existing palette gate (deltaE6.71895).
Restore that shared fine-menu role and its measured block spacing, retaining
the ordinary/light token and all coarse rules; no score threshold changes.
The public menu glyphs are full text-color controls, not muted secondary
icons (reference RGB255 versus current150/152/155). Restore inherited row
color and the shared stroke treatment; Report uses an original generic bug
symbol rather than a severity warning. Its local unavailable dialog and
absence of network/report submission remain required.

MN2 GREEN passes four maintained browser cases/181 assertions. Original
core70 plus regressions pass desktop74, WebKit73 and compact72; all use
owned CPU-scripted fixtures. Normal lint/six types/build pass. Actual fine,
WebKit keyboard-focus and coarse Chinese/light menus were viewed; no label
clipping, coarse targets remain44px, and Report truthfully sends nothing.
Runtime delta is three web files,+7/-1 lines, no new branch, owner callback,
request, timer, dependency or native input. Original full-crop diagnostic
remains; measured core-row extraction removes its omission-related bounds
failure but still does not pass0.90. No V90/readiness claim is made.

Browser Feed rhythm V2 uses the visible19/23 templates, not hidden article
copy. The desktop list starts44px below the prompt instead of the observed
rough36px; large painted action boxes also move the original controls.
Use28px visible action treatment with retained44px effective hit areas,
leaving variable content, original publication/preferences/discussion and
compact controls intact. No per-glyph transform or content fabrication.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-FL2-01 / FI-01, BV1-SHELL | Paired owned Feed and actual generated original publication; inspect prompt/list, More/Love/Discuss | Tighter desktop rhythm; visible control hierarchy with44px effective targets; no hidden or fabricated item |
| BV1-FL2-02 / FI-02/05 | Open More at its extended target, dismiss; Love/reload; Discuss and explicit Send | Actual original menu/action and stored preference; no accidental dispatch or overlapping horizontal targets; keyboard focus returns correctly |
| BV1-FL2-03 / MT-06 | Current desktop19/23, compact touch and WebKit keyboard; actual owner read error/retry | Source-labelled content and original recovery remain truthful; compact target/rhythm unchanged, no clipping |
| BV1-FL2-04 / BV1-B1-07 | Existing shell/Settings off and original core packets | No ordinary-shell, Host/model, ownership or authorization change |

Extend the existing shell browser case for empty Feed layout and the
original private publication driver for actual painted/effective targets
before runtime edits. Preserve current raw19/23 as RED. Reference captures
restore the initial prompt and initial unselected Love state through actual
controls only after their functional persistence checks. Retain all failed
attempts; run targeted/dependent packets, normal source gates and real
rendered review without changing reference masks or numerical thresholds.
Actual error review additionally exposed raw browser transport copy. Reuse
the existing neutral EN/ZH read-failure message only for failed list GETs;
preserve real HTTP/validation details and all uncertain-mutation wording.
Add the visible read-error/retry regression before this bounded copy fix.

FL2 GREEN passes four maintained browser cases/180 assertions. Original
core70 plus the new target/read checks pass desktop73, WebKit72 and
compact71; all use owned CPU-scripted fixtures, not real inference quality.
Normal lint/six types/build pass. Actual19/23 success and EN/ZH read-error
renders were reviewed; extended-target mouse input opens the original More
menu and preferences/discussion/read-only retry retain original receipts.
Desktop visible actions are28px with44px effective hit areas; compact
rules are unchanged. The reused read-failure message applies only to exact
browser transport failures in the existing GET catch, never mutation unknowns.
Runtime delta is two existing web files,+9/-1 lines, no new request, timer,
dependency, backend or native input; three conditional branches normalize
read text. V90 remains open under the retained metric/reference contract.

Browser rail geometry V2 corrects the shared content-box cause, not any
individual glyph. The72px rail includes a1px border, so44px controls
currently center at35.5 rather than the observed36. Preserve the divider
paint, grid columns, all vertical positions, avatars and44px targets.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-RL2-01 / BV1-SHELL | Original paired desktop rail; inspect all core controls and open menu/Search/Agent | Controls center on the actual rail column without consuming a pixel for the divider; no per-icon transform or copied artwork; original destinations/actions/focus retained |
| BV1-RL2-02 / MT-06 | Compact touch and WebKit keyboard; inspect rail/selected states and navigate core pages | Same divider/color, vertical rhythm and hit targets; no clipping or change to selected Host/data |
| BV1-RL2-03 / BV1-B1-07 | Existing shell/Settings neither/single-gate dependent cases | Ordinary navigation/setup unchanged; no extra owner work, API, model or native dependency |

Extend the existing real-browser shell case before the one-rule source
repair; retain f937df2a native geometry/frames as RED. Run focused browser
dependents, bounded original core variants and normal source gates. Review
current raw output and unchanged comparison; no threshold/mask fitting.

RL2 GREEN passes four maintained browser cases/177 assertions and all70
original core checks in desktop Chromium, compact touch and WebKit keyboard.
Normal lint/six types/build pass. One CSS rule uses the same inset divider
paint without reducing the rail content box; all44px controls center on the
72px/compact column, vertical positions and avatars stay unchanged. Actual
settled Main/Feed renders were reviewed. Runtime+1/-1 CSS line, no branch,
owner call-path, request, timer, dependency or native change.

Reference capture now restores the actual initial Feed prompt through its
original editor after functional tests, then waits for natural transient
confirmation dismissal. Model setup waits for the original empty inventory
before keyboard activation. A compact preference probe re-enters General
after the existing breakpoint re-render. Failed attempts are retained;
none is a product fallback, silent mutation replay or metric change.
V90 remains unaccepted; matched Feed imagery improves without relabelling
historical results or copying private content.

Browser Search rows V2 follows the matched24 condition, not mixed file/chat
fixture data: five original conversation recents and the first highlighted
row. Current one-line rows are44px with bare leading glyphs; the observed
row rhythm is about48px with a public rounded leading cue. Hidden names/
content are not reconstructed. Preserve variable-height file/snippet rows,
actual keyboard selection, source fencing, targets and draft/close owners.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-SR2-01 / GS-01/05 | Original owned chat/file sources -> Search recents/query -> keyboard select/open -> Escape | Readable padded leading cue and row rhythm; original text/path and correct source target; decorative glyph never takes focus or swallows activation |
| BV1-SR2-02 / GS-01/03 | Actual Main/file hit, lost/read-failed query and explicit retry, then reopen | Same original request/generation/owner fences; no fake or stale results, query replay mutation, model call from inspection or lost draft |
| BV1-SR2-03 / MT-06 | Desktop Chromium/WebKit, compact touch and retained ordinary gates | Contained actual success/error/recovery; file details remain variable-height and reachable, at least existing touch targets; no ordinary-shell leak |

Add a focused browser case to the existing services lane before runtime
edits; use a real public UTF-8 file and original target lookup. Retain the
matched raw RED and failed source-fence fixture attempt. Run affected core
Search workflows plus normal source gates and review actual native output.
No reference/mask/method/threshold change or V90 pass follows.

SR2 GREEN passes four focused/dependent maintained browser cases with176
assertions and all70 original core checks in each of desktop Chromium,
Chinese/light compact touch and desktop WebKit keyboard. The desktop run
makes23 CPU-scripted calls including five genuinely submitted matching
recents; compact/WebKit make18 each. Actual desktop reference/current,
compact message-hit and WebKit message-hit renders were viewed.
Normal lint/six types/build pass. Search runtime delta is two web files,
+4/-3 lines: one decorative span per existing bounded result, no new branch,
listener, request, timer, dependency or owner call path.

Matched fixture setup now uses the reference's conversation-result condition
instead of later file-read recents, retains the actual source-changed error
and explicit read-only retry, and does not tap an already-disabled approval.
The B1 breakpoint check re-enters Devices after the original tab re-render
before measuring settled compact Back. None changes product state handling.
The changed Search diagnostic improves from0.345058 to0.488454 under the
same reference/metric but remains below0.90. All18 current numerical
core/Settings candidates still fail the image gate; actual review and
functional passes are not relabelled90% or complete-browser readiness.

Browser Devices presentation V2 follows the actual current14/31 renders:
device rows omit the reference's generic device cue and detail Back lacks
the common circular surface. Keep original IDs, actual current-device
labelling, unknown OS, read-only inspection and revoke confirmation.
Use a generic device illustration, never infer an OS from a name.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-DV2-01 / BV1-08 | Paired owned browser -> Devices -> original named device -> Back | Readable generic device row cue and common circular Back; original name/current identity retained, no invented device or OS |
| BV1-DV2-02 / MT-06 | Desktop and compact/touch device details, long names and read-only key/value rows | Compact desktop row rhythm; 44px compact Back and effective desktop target; no value clipping or hidden OS fallback |
| BV1-DV2-03 / BV1-B1-05/07 | Existing B1/off variants and original second-device pair/cancel/revoke flow | Presentation remains Muse-only; original authorization, exact target ID, confirmation, revocation and settings stay unchanged |

Extend the existing B1 browser case with the visible cue/Back regression
before runtime edits; retain its RED and14/31 raw references. Run its
focused/dependent packet, normal source gates and actual current desktop/
compact renders. No backend/schema/native/OS change or V90 pass follows.

DV2 GREEN passes the three focused/dependent browser cases with164
assertions and the original compact/WebKit device/data packets with14
checks each and no model calls. Normal lint/six types/build pass.
Current native list/detail renders were viewed: generic device cue,
common circular Back and denser desktop key/value rhythm, with actual
names/current identity and explicitly unreported OS. The initial paint
probe was corrected to await the existing background transition, not
relaxed. A separate maximum-length-name boundary was not rerun.
Runtime delta is two web files,+18/-5 lines, no new branch, request,
timer, dependency, native input or authority. Original pair/revoke/
cancel/export owners and ordinary/single-gate behavior remain unchanged.

Browser Settings appearance V2 follows the current rendered General RED:
the desktop Mode control is 112x40 and its row is 72px, while the reference
has a roughly 94x36 control in a 56px row. The 18px accent circles and 27px
stride are visibly smaller/tighter than the reference's 24px/32px rhythm;
Auto lacks its separate selected-check cue. Approved cloud/account omissions
remain omissions, not blank cards to restore. Keep the existing system font,
all preference IDs/values and compact/coarse overrides. Do not repair scores,
reference masks or individual glyph positions.

| Case | Setup and user actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-SG2-01 / BV1-B1-02 | Paired owned EN-dark desktop General; inspect Mode and accent rows against the fixed reference | Compact desktop Mode pill, 56px row rhythm, readable 24px swatches on 32px centers; selected Auto has a separate non-color check cue; no quota/account placeholders restored |
| BV1-SG2-02 / BV1-B1-02 | Select Light/Dark/System and named/Auto accents; keyboard, refresh and reopen | Original local preference IDs persist; exactly one selected mode/accent; original configured colors and live focus preserved; no Host/model/content write |
| BV1-SG2-03 / MT-06 | Actual compact Chinese/light touch and WebKit desktop keyboard; scroll and return | Existing 44px Mode targets and accent vertical targets retained; wrapping remains contained; current source success/selection frames reviewed |
| BV1-SG2-04 / BV1-B1-05 | Revisit essential Settings and original secure-store Add form after the shared stylesheet change | Common nav/header/fields and original owners stay unchanged; no secure-store, permission, device or data operation from inspection |
| BV1-SG2-05 / BV1-B1-07 | Repeat ordinary/neither and each single-gate Settings packet | Presentation remains consumer-only; ordinary preferences, no-model setup and deferred bookmarks keep their existing behavior |

Use the existing maintained services browser lane for the focused regression,
the original B1/dependent core packets for behavior and native raw Settings
captures for actual review. Preserve the RED report, run lint/six types/build,
record LOC/call-path/performance review and keep V90 and real-inference gates
separate. No account, external model, installation or deployment is authorized.

SG2 GREEN passes the three focused/dependent maintained browser cases with
158 assertions, the original Chinese/light compact Settings packet with92
checks, and normal lint/six types/build. Current desktop Mode is94x36,
Appearance rows retain56px rhythm, and24px swatches use32px centers. Auto
now has a non-color selected-check badge; local preference values and
compact targets remain unchanged. Eight actual native Chromium Settings
pairs, WebKit General/Add form and actual compact General were viewed.
This changes only two web runtime files by+11/-1 lines, adds one rendering
conditional and no asynchronous work, backend/native contract or owner
call path. No new dependency or resource request is introduced.

The recovered core packet also passes70 checks each on current desktop
Chromium, Chinese/light compact touch and desktop WebKit keyboard, with18
owned CPU-scripted calls each. Fixture corrections respect the original
compact generation-chat overlay, enable touch on the secondary paired
browser and scope preference setup to the top frame rather than the
sandboxed Space. These are not product fixes or real-inference evidence.
Current native core/Settings rasters remain below the frozen numerical
V90 diagnostic; neither these checks nor rendered review establishes a
90% or complete-browser readiness pass. No deployment was performed.

Browser-core Settings cleanup V2 covers only the consumer Settings entry,
General, deferred bookmarks and directly related Help/Legal content. It
replaces the historical eleven-section MT-01 expectation for this slice,
not the original data/runtime owners or other MT evidence. With no existing
verified aggregate token source, hide Usage rather than build a counter.
Remove account/invite/plan placeholders and primary Wallet, messaging and
live voice/avatar destinations; retain truthful deferred bookmarks and all
essential/advanced setup, including About. Keep optional configured media,
technical limits, authorization, storage and default-off gates unchanged.

Pre-edit setup: normal invitation/code pairing to an owned empty loopback
Host through `Host.open`/`startServer`, no selected model or real provider.
Freeze the driver, assertions, source hashes and actual RED screenshots
privately before runtime edits; setup failures are not product RED. Use
EN-dark desktop and ZH-light compact, then neither/single gate enabled.

| Case | Page/actions | Required visible result and invariants |
| --- | --- | --- |
| BV1-B1-01 / MT-01 | Normal pairing → core rail/menu → Settings list/General | Original core navigation; only supported consumer sections; no account, invite, quota, allowance, reset-cycle, Upgrade or unverified usage placeholder |
| BV1-B1-02 / MT-02 | General language/mode/accent; keyboard focus, scroll, reload | Existing preferences and EN/ZH copy; contained scrolling, reachable controls and live focus; no Host mutation from inspection |
| BV1-B1-03 / MT-03 | General → Models/Host/Workspace/Repositories/About → Back | Original setup owners, truthful no-model/Host state, top/heading/Back; no selection, Host navigation or config loss |
| BV1-B1-04 / MT-01/05 | Old Wallet/channels/voice bookmarks, reload, Back/General | Explicit deferred state, no disabled payment-brand mock or account setup; optional media setup reachable only as real Models; no silent Host switch or data deletion |
| BV1-B1-05 / MT-04/05 | Devices, secure store, permissions, data, Help and Legal | Essential existing controls reachable; real documentation/license links, not inert feedback/cloud-terms controls; inspection does not pair/revoke/reset/connect |
| BV1-B1-06 / MT-03 | Hold/fail Models read, Back before completion; explicit retry | Actual failure and recovery, usable Back, late reads cannot replace General; never select a model or invent success |
| BV1-B1-07 / MS-01 | Neither gate and each single gate, ordinary setup and old bookmarks | Original ordinary Settings/config and advanced owners; no opt-in shell leak; deferred bookmarks acknowledge unavailability safely |
| BV1-B1-08 / MT-06 | Actual current desktop/compact rendered capture and review; retained config/read hashes | No clipping/overlap or dead primary destination; review raw source-stamped images, preserve named proof and remove only owned data/caches |

Run the existing Settings/Secrets/CN/PP/DC dependent selectors, normal lint
(including six type projects) and build after the bounded repair. Keep
actual UI/protocol outcomes, faults, cleanup and reviewed-image receipts in
private `files/browser-v1-b1/`. This packet is not complete-browser readiness,
a new similarity measurement, native acceptance, installation or deployment.

Pre-edit paired RED completes setup and all 73 checks per variant: desktop
reproduces 15 failed expectations and compact 16. The unwanted Usage is
unmeasured explanatory copy, not an observed enforced/numeric quota. Real
frames show account/invite placeholders, three deferred primary sections,
disabled payment mocks, inert Help submissions and hidden original About.
Compact advanced Back also leaves focus outside the dialog by targeting a
hidden nav control. Eight selected raw frames were viewed before runtime
edits; the new maintained B1 browser case fails on the actual General copy.
Original presence heartbeats and locally blocked catalog favicon requests
are fixture expectations, not product defects; raw attempts stay retained.

Rendered self-review also finds WebKit's raw English “Load failed” in the
Chinese compact Models read-error state. A separate actual paired 82-check
RED reproduces that one copy failure before its repair. Normalize only the
consumer Settings network-read feedback to the existing localized message;
retain explicit Retry, late-read fences and ordinary-mode error behavior.

B1 GREEN passes 530 actual paired UI checks: Chromium and WebKit each run
92 desktop EN-dark and 92 compact ZH-light checks; ordinary and both
single-gate packets pass 54 each. The 16 maintained B1/Settings/Secrets/
CN/PP/DC dependent cases pass 725 assertions. Normal lint, all six type
projects and resource/portable builds pass. Protocol model fixtures remain
explicitly scripted; the B1 UI Hosts have no selected model.

Thirty-nine current rendered frames are reviewed: 27 directly and 12 by
exact-byte matches to viewed payloads, plus nine retained RED frames.
Viewer batches stay below 1 MiB encoded. Two runtime files change
+26/-55 lines; CSS, backend/schema/storage/authorization and native inputs
are unchanged. Existing configuration hashes, paired identities, browser
preferences and unsent drafts survive; inspection never mutates content
or settings, apart from original presence heartbeats. No new usage owner,
dependency, endpoint, timer, primary IA, installation or deployment.
This closes B1 only, not all browser workflows or a similarity/native gate.

Visual V1 prioritizes the actual95% goal, independently of functional-ID
counts: shared desktop Settings shell and real blank Add-password state,
against verified UI09 public regions/UI29 at800×600/DPR2/EN-dark. Before
production edits, the reference-only regions and foreground SSIM/edge-F1
method were frozen in private `files/muse-visual-v1/contract.json`.

The real paired baseline reproduces hidden desktop Close, cumulative nav
rhythm/selection/heading drift, differing generic icon semantics and palette.
Frozen component gates pass0/18 public UI09 components and0/25 UI29 components;
whole valid-area foreground SSIM is0.1531/0.3569 respectively. These are strict
defined pixel diagnostics, not a claim that the entire product is15%/36%
similar. Actual current/reference/overlay frames were viewed before edits.
DOM-only geometry, large blank areas and redacted content cannot certify95%.

Repair only observed Muse desktop presentation, preserve compact/off behavior,
non-default accent choices, original owners and visible truthful store/privacy
information. A redundant Add-only notice may move back to the already visible
Store context; edit/error/recovery notices remain. No billing/account mocks,
new destination or proprietary artwork. Native Safari/physical/model/resource,
unmeasured states and whole-App95 remain unaccepted; functional counters do not
advance. Tool dependency/interpreter and locator-rounding corrections are
fixture setup, not product RED or a change to the frozen scoring method.

V1 controlled presentation repair restores36px navigation rhythm/32px
selected rows, reference heading insets,28px desktop Close (including Add),
same-semantics original generic glyphs, measured dark palette/dividers,
default Auto accent and form field/action placement. Explicit accent choices
and compact layout remain. The repeated Add-only notice now stays in the
already visible Store context; edit/error/recovery notices and actual
plaintext/private-file facts are retained. Actual filled/pending Close,
retired-result behavior and read-only recovery pass in Chromium and WebKit.

The frozen visual gate is **not passed**: final Chromium UI09 public0/18,
UI29 2/25 components. Its Add foreground SSIM changes0.356870→0.782113 and
edge-F1 0.473297→0.971569; only URL/Username inputs pass both95 gates.
Current WebKit Add scores0.536574/0.965238 with0/25 components. No engine
averaging, mask expansion, post-registration or native-Safari claim. These
are strict defined diagnostics, not a whole-product similarity percentage.
UI09 private contents and non-desktop references remain unavailable; whole
V95 stays0. Remaining text/glyph/Close/eye/action differences stay explicit.

Final affected UI packets pass258 checks:Permissions desktop92,
connector/store desktop64/compact64/off12, and matched-flow
Chromium11/WebKit11/compact4. Ten maintained CN/SS cases pass560 assertions;
normal lint/six types/build pass. One compact driver raced a successful
original catalog refresh after fault removal; its actual ready state is now
recorded rather than clicking an obsolete Retry, with no product fallback.
Runtime changes are3 web files,+37/-3 lines, no backend/schema/native change,
dependency, request or timer. Original2149-ID functional counts do not move;
earlier Settings renders retain their historical source stamps.
Private evidence/remaining work: `files/muse-visual-v1/handoff.json`.

UX-F2 freezes the remaining 15 original connector/store F IDs at `9ed35f77`:
five connector rendered callers, five Settings services conditions and five
Muse Passwords conditions. The private pre-edit V2 plan exercises real paired
API/web/MCP owners, controlled OAuth consent, configured-versus-verified,
stale sources, loading/failure/retry, exact read-only recovery, Passwords
conflict/deletion, nested original services/secrets and three off modes.
No new top-level destination, real account, selected model or Spark permission.

Actual paired RED in desktop dark and Chinese compact light reproduces lost
tab focus, detail loading/error retaining the directory title (and no desktop
Back), generic Advanced services title, and failed Advanced services/secrets
reads retaining the consumer heading with no desktop Back. A focused nine-check
desktop run reproduces eight assertions; the Host/no-model precondition passes.
Actual source-stamped RED frames were viewed before editing production code.
Reuse existing focus and heading/Back owners; leave API, storage/schema,
ordinary clients and native inputs intact. Scope, raw reports and viewed frames:
current-session `files/muse-f2/`. No F2 acceptance counters advance at RED.

F2 navigation GREEN passes 58 desktop + 58 compact + 12 off checks, ten
original CN/SS owner cases with 560 assertions, and normal lint/six types/build.
Twenty-seven selected current rendered frames were reviewed. That review
found internal policy-source enums displayed as consumer copy, including in
Chinese. A separate actual-owner RED sets fallback/global/service/action
resolution in turn: all four native-label checks fail while the original
owner scopes agree. Its compact frame was viewed before the copy repair.
The next change localizes only those distinct sources, explicitly names an
unavailable source rather than inventing a default, and preserves each policy.
No F2 row is accepted yet; earlier rendered evidence keeps its own source stamp.

F2 final GREEN closes the frozen 15 original IDs as specific-condition passes.
Final desktop64/compact64 plus three off-mode packets of4 checks pass (140
total); this includes actual Back from failed and still-held selected reads,
not merely arrow visibility. Ten original CN/SS owner cases pass560 assertions;
their backend/protocol inputs remain unchanged. Final normal lint/six types
and build pass. Twenty-eight final frames are reviewed:8 directly and20 by
exact-byte matches to reviewed payloads, with original source stamps/flags
retained. Four real policy origins have native labels without changing rules.

The original API/web/MCP owners, owned DCR/PKCE exchange, explicit account
selection, configured-versus-verified and remote-revocation503 remain distinct.
Real stale-source and paired-browser credential conflicts/deletion, committed
dropped response, identity-only same-tab recovery and read-only proof do not
replay writes. The Passwords empty/filter composite is accepted only for its
actual empty caller; no absent filter or hypothetical search is invented.
Advanced original services/secrets keep title/top/Back during failed reads.

Runtime delta from `9ed35f77`:3 web files,+21/-4 lines, no new runtime file or
dependency. Existing focus/heading/Back and original owner requests are reused;
the four-entry display map has an explicit unavailable-source label. No CSS,
backend/schema/storage or native inputs change, and no new native-build or
upgrade certification is claimed. Driver assumptions about invalid-definition
detail and create-versus-edit HTTP were corrected only in the fixture.

The additive ledger is1168 pass/365 planned/598 blocked/18 source N/A; other
original IDs are unchanged. Whole-product E2E, V95, real accounts/models,
physical/native/24-hour, source push, installation and Spark rollout remain
unaccepted. Task-owned run data/caches and unselected temporary rasters are
retired; selected raw proof remains private in `files/muse-f2/handoff.json`.

UX-F1 continues exactly25 still-planned original Permissions caller IDs:
the `permissions.ts` load/error/save, policy menu, reset and protocol
confirmations; five Settings Permissions states; and the original Reset-all/
selected-scope contracts. Earlier accepted F dependencies are not reopened,
and connector/password F rows remain separate. The frozen private scope
and pre-edit V2 plan cover normally paired Muse-mode loading/failure/retry,
real policy writes and caller focus, named reset/protocol ranges, safe
Cancel/Escape/backdrop, exact lost-result read recovery, peer/late callbacks,
and EN-dark desktop/ZH-light compact/off behavior. Reproduce before changing
code; reuse the original owner/ask/menu and keep native/default-off behavior.
No actual direct connection, model, external account, OS or Spark action.

UX-F1 current-source RED executes nine checks, with three reproduced
failures: a confirmed policy save leaves focus on BODY; selected-reset
confirmation omits the selected object; protocol confirmation omits the
actual protocol. Real paired screenshots were viewed before product edits.
The first driver needed the existing same-route reload convention; that
checker correction is separate from the three app defects. No backend
permission/schema change or new pass is claimed by this RED checkpoint.

UX-F1 GREEN dispositions the frozen25 IDs:24 specific-condition passes
and1 source N/A. The policy caller has exactly three fixed choices, so its
generic long-menu-scroll variant is not fabricated; real compact menu
placement and keyboard/touch use are verified under the ordinary menu IDs.
Final paired desktop92/compact94 checks plus9 default/single-gate checks
pass. Four original PP/DP owner cases pass77 assertions; normal lint,
six type projects and resource/portable builds pass.

Web-only fixes reuse the existing focus helper and ask/menu primitives:
preserve the current action/scroll after saves; name selected reset and
protocol targets; retain reset claim strength; localize the Chinese fetch
error and remove the measured orphan line; expose the existing nested
Advanced heading/Back handler and start that page at its top. Original
authority, API payloads, storage formats, CSS and native inputs are unchanged.
No new storage-upgrade/native compilation or real-model claim is made.

Current rendered frames were reviewed directly or by exact-byte matches
to already viewed frames, with stored image-payload receipts. A transient
immediate-touch highlight cleared in an unmodified settled capture; both
are retained without a speculative CSS repair. Earlier failed driver
attempts are not counted as passes. The additive overlay yields1153 pass/
380 planned/598 blocked/18 source N/A; other F dependencies and the remaining
15 connector/password F IDs are unchanged. No V95, complete-product E2E,
installation, push or Spark rollout claim. Private evidence:
current-session `files/muse-f1/handoff.json`.

Focused generic Secret recovery owns only
`UX-E-settings-secretDialog-1095-formDialog-072066a` under SS-03/SS-04/SS-05.
Before implementation: add optional stable entry identity/revision and bounded
generic request receipts to the original Secrets version-1 owner, sharing its
serial atomic writer with typed, website and API/MCP mutations. The paired,
double-gated route accepts expected identity/revision and returns exact request
proof without values or value fingerprints. Reused request IDs never apply
new inputs; unrelated legacy callers keep their original response contract.
The advanced form freezes uncertain input and offers explicit read-only
verification, with separate missing/superseded/deleted/unavailable outcomes.
Only bounded request metadata may survive same-tab reload. A normal immutable
predecessor/current Supervisor matrix at the owner-approved short fixture
location is required alongside affected protocols, rendered UI and source
gates. The normal-entry preflight passed27 checks without changing the socket
guard; this is not receipt implementation or full acceptance. The detailed
pre-edit page and V2 plan is in the private business UI-state plan.

Runtime `24ff1097` closes this one generic Secret recovery remainder for the
stated conditions. The maintained affected/dependent packet passes12 cases/
579 assertions; normal no-env lint, six TypeScript projects and resource/
portable builds pass. The frozen normal package matches all five changed
runtime files. Actual paired packaged Chromium executes53 checks across
nine rendered states, including EN-dark desktop and ZH-light compact;
seven frames are byte-identical to already viewed current-source frames,
and two additional packaged frames were viewed directly. Enabled recovery
text has an unrounded minimum contrast of4.5024948619197485. This is not
foreground V95, Safari/native/physical or whole-product acceptance.

The actual immutable8e247397 writer creates ordinary credentials and an
original generated API binding. Current normal-launcher reads/writes and
second launch, plus separately explicit-gated packaged request proof,
pass57 checks across the three before/after matrix rows. Original values,
bindings, device authority and ordinary files survive; an ordinary-mode
edit supersedes only its affected receipt. Normal Supervisor retains its
original default-off Muse behavior and unchanged private-socket guard;
canonical gated entry is not relabelled as Supervisor acceptance. Two
invalid synthetic-manifest attempts were corrected only in the fixture.

The additive one-ID overlay leaves the original E3 evidence unchanged:
effective ledger1129 specific-condition passes/405 planned/598 blocked/
17 source N/A. Website-clear acceptance remains separate and planned.
Task-owned processes, data/caches and unpacked staging are retired; selected
proof and immutable archives remain private. No preview installation,
push, native compilation or new external resource is claimed. Evidence:
session `files/secret-recovery-handoff.json`.

The focused HTTPclear continuation owns only
`UX-E-settings-serviceDetail-780-toast-f4c7805`; it does not reopen E3's54
or the separate generic Secrets proof owner. Its frozen original-owner/V2
contract and actual viewed HTTP200/cookie-absent/localStorage-present RED
are in `files/muse-site-data-clear-evidence/`. The Linux clear now uses the
selected manifest's actual origin (scheme and port), retains the existing
port-independent service-domain cookie scope, retires only target-origin
pages and not-yet-navigated target service pages, and reports incomplete/
possibly partial execution explicitly. Unrelated origins, port storage,
Profiles, credentials, approvals and device authority remain separate.
The original BOTH-gated confirmation declares the actual scheme/port origin
and cookie-domain scope. Its original route rejects a changed origin before
effects; missing owner scope is unavailable, and a lost/unconfirmed response
is explicitly unknown rather than full success. Legacy no-body callers and
ordinary/off confirmation copy retain their original request behavior.
Maintained original Services protocol cases exercise four gate combinations,
real Browser target failure, fresh/reopened read-only effect verification,
and real partial origin-clear/browser-close before cookie removal. The
normal-package predecessor/write/upgrade/relaunch and current paired UI
gates remain required; source or an HTTP200 alone does not accept this ID.

HTTPclear runtime `30e28ab7` fixes the original HTTP-origin effect and retains
the original CDP `all` effect: the actual normal predecessor matrix caught
cookie resurrection when that effect's cookie component was omitted. The
corrected immutable8e247397→normal-package write/clear/two-relaunch matrix
passes74 checks across6 rows;27 affected protocol cases/928 assertions and
normal no-env lint/build/six types pass. Five actual native graphs and
758 native/207 resource-project hashes are unchanged; no native compile.
Thirty-nine actual PNG deliveries total768,180 encoded bytes, with no
withholding or quota-reset assumption; historical/rejected labels remain.
This one ID is still planned: the actual normal Supervisor rejects the owned
SESSIONFILES path at its104-byte socket guard. Canonical packaged main is not
normal-entry acceptance. Genuine owned HTTPS storage effects, unchanged
ordinary/off contrast and the original Viewer technical identity label are
not accepted. No original54/global counters are advanced, no generic Secrets
proof repair or protected Preview change is included. Exact proof and
cleanup: `files/muse-site-data-clear-handoff.json`.

The later normal-entry HTTP behavior continuation at unchanged runtime
`24ff1097` passes 144 checks across eight rows. Actual immutable predecessor
Browser writes are persisted before upgrade; the ordinary paired Settings
served by the actual normal Supervisor executes one confirmed clear.
Independent canonical-fixture readback verifies old/new target removal,
peer/port/inactive-Profile preservation and two stopped normal restart
cycles. Normal environment/URL admission and the socket guard are unchanged;
canonical loopback staging/readback is never claimed as normal navigation.
The actual report-phase sequence confirms no reseeding during readback.

Two full-viewport frames resolve a cropped-toast ambiguity: the real
feedback is visible, and no product fix was needed. The first fixture used
a wrong pairing200 checker; the real contract is201, and only the checker
changed. This clears the old normal-entry HTTP behavior blocker, not the
entire composite source ID. Properly trusted HTTPS and broader ordinary/off
visual/contrast coverage remain unaccepted; its status remains planned
and ledger counts do not move. No new runtime/native inputs, Spark activity,
push, deployment or V95 result. Current-session evidence:
`files/http-normal-entry-handoff.json`.

UX-E3 is bounded to the immutable original54 Settings rows:
security15/confirm5/serviceDetail2/message1/recovery1/verify1/submit1/remove5/
form7/secrets5/secretDialog11. Its pre-edit caller/owner/V2 plan and exact
IDs are in `files/muse-ui-e3-evidence/plan.json` and `scope.json`.
Original ordinary Security confirmations are not replaced by Muse Devices.
Website data, saved preference, credential metadata and authenticated
connection proof remain separate. The focused SS-04 checks cover original
generic-form dynamic-field busy/late callbacks, website validation/CAS/
unknown read-only proof, exact delete range, cancel/focus/scroll and
ordinary/off behavior; no new vault/encryption/injection or policy audit.

UX-E3 runtime `04986036` now dispositions exactly54 original IDs:
**52 specific-condition pass,2 original-owner planned,0 source N/A**.
The remaining IDs are `UX-E-settings-serviceDetail-780-toast-f4c7805`
and `UX-E-settings-secretDialog-1095-formDialog-072066a`.
Actual HTTP-origin site clearing removes the owned cookie but retains
localStorage, so its200/success toast is not accepted. An original generic
Secret write with a lost committed reply has no exact request/revision
read-proof; metadata presence/hash is not newly saved-input proof. These
two owner changes require their proper boundary/compatibility work, not
a new vault, value-read endpoint, automatic replay or waived gate.

Viewed RED/checkpoints precede minimal web-only fixes for dynamic generic
fields pending, old generic/service completion replacing a new caller or
toasting late, replacement Cancel focus, three ordinary Security danger
labels, Saved/Local-delete text, wrapped pending feedback and native ZH
credential errors. Runtime changes are73 added/14 removed lines in three
web files; original owners/API/schema/consumers/native inputs are unchanged.
49 actual readable CSS deliveries are34 accepted/15 rejected/0 historical,
1,501,828 encoded bytes, no withholding/reset assumption; capture/viewer
stopped. Ten final clean-runtime workflows execute633 checks:632 pass and
the exact retained site-owner effect fails; generic unknown proof absence
is separately demonstrated, not accepted. Three off combinations preserve
ordinary behavior; unchanged ordinary generic colors/focus are not blanket
visual acceptance. Normal no-env lint/build/six types and9 original
protocols/412 assertions pass. Five actual native graphs and758 native/
207 resource-project hashes are unchanged; no native compile/storage matrix
or promotion claim. Actual accepted text/focus minima are
4.5024948619197485/3.9169496326546187, unrounded.

All54 owned QA runs and invitations are retired;49 reviewed originals/
source/rollback remain,56 exact unselected rasters are removed. Complete
2149-ID history retains atomic5 and C2b through parent E2bR overlays:
1128 pass/406 planned/598 blocked/17 N/A, including the unchanged genuine
notification resource and native/physical blocks. Authorities:
`files/muse-ui-state-ux-e3-results.json` and
`files/muse-ui-security-store-handoff.json`. Protected installed310/PID45320/
health200 and parent pointers/counters are untouched. Only the exact two
owner remainders or separate F–I/features/promotion follow, not all Settings,
all Muse, all states or V95.

Additive E2b viewer closure only: parent directly viewed the two original
validation-message PNGs at unchanged runtime `2bbfac28`, original400/retained
drafts/saved address unchanged. `files/muse-ui-state-ux-e2br-results.json`
SHA256 `e4de1d1ac148f2cecda709a1e5d0f7747474a209f7df0c5061876e6be52d3a98`
records2 actual deliveries/96,076 encoded bytes, error text6.907533565742727
and actual dark primary glyph4.520252793641685. This additive overlay closes
effective E2b47/47; the historical45/2 report below is immutable, not new E3.

UX-E2b (runtime `2bbfac28`) dispositions exactly47 immutable original rows:
pairDialog11, machineDialog10, keyDialog11, machineRows5 and models10.
**45 pass,2 planned**. Exact remaining validation-message frames are
`UX-E-settings-pairDialog-504-formDialog-state-2ce98f9` and
`UX-E-settings-machineDialog-514-formDialog-state-436d14e`. Their original
owner400 refusals execute correctly, but their exact pixels were not viewed;
503/404/transport frames are not substituted. Only one normal-caller dialog
frame per ID remains at the unchanged runtime, not a source/integration task.

Viewed REDs/checkpoints precede fixes for ordinary Connect contrast/rejection
focus, original Models caller/focus retirement and replacement controls,
single-flight visible busy, native picker focus, Default/Ready text and
native key-range copy. Original machine/model IDs, aliases, weights,
capabilities, Host/Profile/epoch/auth and persistent owners remain unchanged.
Configured/listed/controlled-health metadata is not provider/model quality.
Only six web files change:102 added/43 removed lines, no native/shared input.

49 actual original CSS-scale deliveries are32 accepted,15 rejected and
2 historical,1,529,240 encoded bytes; zero withholding/reset assumption.
Two unopened exact Main-component raster aliases are separately proved and
not extra views. EN/System/dark desktop, critical ZH/light390, native masking,
real scroll, keyboard/touch/reduced motion and original failure/unknown/
late/peer404/removal conditions have owner-specific evidence.
194 representative checks, three off combinations, direct More15/fields23,
normal no-env lint/build/six types and10 protocols/176 assertions pass.
Five actual native graphs and758 native/207 resource-project hashes are
unchanged; no native compilation, storage-upgrade, supervisor or promotion
claim. All78 owned runs are retired;49 reviewed originals/two aliases and
source/rollback remain,18 unselected rasters are exactly removed.

Whole2149-ID history retains atomic5 and every C2b–E2aR overlay:
1074 pass/460 planned/598 blocked/17 source N/A. Closed E2a59, native16,
four external-integration statuses and the E1 notification-error blocker
are unchanged. Authorities: `files/muse-ui-state-ux-e2b-results.json` and
`files/muse-ui-models-hosts-handoff.json`. Next only the two exact frames,
then separate E3security54/F–I/features/promotion; not all Settings/Muse/V95.

UX-E2aR (runtime `a7d68376`) closes only original
`UX-B-app-start-2831-rendered-state-8bcedc8`. The original sheet owner now
distinguishes retirement from user close: route supersession does not invoke
acknowledgement/markSeen or restore retired focus. Original firstRun leases
and Settings retire before Muse local-entry status/error publication; existing
draft/attachment maps keep original Main/Side ownership and a held upload
completes once without cancellation/replay. Explicit Get started/Got it and
both off modes retain their original semantics. Only23 added/8 removed lines
in three web files; no auth, persistent owner, CSS or legacy Connect change.

Current-byte RED was viewed before checkpoint `661517b7`; matching GREEN was
actually viewed. Two new tiny CSS-scale deliveries use13,496 encoded bytes;
cumulative45 deliveries/1,566,684 bytes, no withholding/reset assumption.
Focused35+4+4 checks, normal no-env lint/build/six types,9 protocols/149
assertions and five actual native graphs pass;758 native/207 resource-project
hashes are unchanged, not native compilation or storage-matrix acceptance.
The closed E2a55 pass/3 N/A/1 planned evidence remains immutable; this one-ID
overlay yields effective56 pass/3 N/A, not a59-state rerun. Whole2149-ID history
is1029 pass/505 planned/598 blocked/17 N/A, with prior external/native/
notification boundaries unchanged. Authorities:
`files/muse-ui-state-ux-e2ar-results.json` and
`files/muse-ui-local-startup-handoff.json`; no broader Settings/E1 campaign.

UX-E2a (runtime `5e7d5d6b`) is exactly59 original IDs: Settings Devices10,
pairing5, outside11, Connections25, plus B1R Connections7/startup1.
Disposition is **55 pass,3 source N/A,1 owner-only planned**, not all Settings.
Original Devices revoke now prevents reentry and reconciles failed/unknown
outcomes read-only. Outside submit/feedback and confirmed navigation retain
their original Settings/Profile/epoch caller; confirmations name the saved
URL. Original authorization loss closes stale Muse Settings. All33 added/
10 removed lines are in three web files; original auth/Host/Profile/grant,
Main/Side/draft/attachment/quote and persistent owners remain unchanged.

Actual original outside and Host-switch links reach a separately paired owned
TLS Host. Both pending guards were reached, including a real intercepted
browser file chooser completed after the original Leave ask opened; no OS
picker/permission or app-state override. Native EN/ZH, dark/System desktop,
light390/touch/reduced motion, keyboard/focus and nonzero scroll were exercised.
The three source N/As are only the synchronous Host-switch submit's nonexistent
awaited pending/remote-rejection/late-reply states, not waived real I/O.

Exact remainder `UX-B-app-start-2831-rendered-state-8bcedc8`: original trusted
LP-03 grants actually admit/reuse/refuse with201/200/403/404 and preserve the
independent phone invitation, but same-document failed reentry can remain
covered by the preceding first-use onboarding sheet. Its captured pixels are
rejected. Correct the original presentation owner's retirement without
silently acknowledging the disclaimer or discarding/replaying pending work;
do not infer completion from API/pending proof or reopen a full E1 audit.

43 actual image deliveries are31 accepted/12 rejected/0 historical,1,553,188
encoded bytes, zero withholding; one separately captured exact-raster alias
is retained without counting another view. Text minimum4.5024948619197485 and
semantic nontext3.3609857091517106 are actual stable unrounded paint values.
The unchanged ordinary unpaired Connect button's2.1098110773113743 contrast is
an explicit rejected outside-59 legacy observation, not an accepted new Muse
page. No-env lint/build/six types and9 maintained protocols/149 assertions pass;
five actual native graphs and758 native/207 resource-project hashes are
unchanged. No native compile, storage matrix, supervisor/promotion or V95 claim.
The full2149-ID historical overlay is1028 pass/506 planned/598 blocked/17 N/A;
four unavailable external features,22 Mac preflights,597 native blockers and the
separate E1R notification-error blocker retain their honest dispositions.
All53 owned runs are stopped/retired, selected originals and source/rollback
remain,50 unviewed rasters are exactly removed, and protected310/PID45320 stays
healthy and untouched. Authorities: `files/muse-ui-state-ux-e2a-results.json`
and `files/muse-ui-connections-handoff.json`. Next: the exact startup owner1,
then separate E2b47/E3security54 and F–I/features/promotion.

UX-E1R (runtime `f8da04f3`) continues **only the exact nine** E1 remainders:
eight self-UI passes and one genuine notification-error blocker. Actual saved
machine `Settings.more`, machine Pair/Edit fields, Profile Skills New/Upload/
open/cancel, and real nonempty conversation Export download → Profile file
input → import confirmation/adoption were exercised through their original
owners. Three scoped Muse CSS lines correct actually viewed/checkpointed
placeholder and light switch REDs; no runtime, storage or native owner changes.
The pre-denied owned Chromium uses `--deny-permission-prompts`; its unmodified
native request probe returns non-granted without throwing, while the actual UI
returns before Allow/subscription. The exact `notifications-error` catch is
unaccepted, not inferred from denied UI or fabricated by granting permissions.

The28 actual CSS-scale image deliveries are21 current accepted/5 rejected/
2 historical,762,192 encoded bytes, zero withholding. Actual text minimum is
4.5024948619197485 and semantic nontext3.3609857091517106, unrounded. Normal
no-env lint/build/six types and11 maintained protocol cases/393 assertions pass;
five actual native graphs and758 native/207 resource-project hashes are
unchanged. Full2149-ID history is973 pass/564 planned/598 blocked/14 source N/A:
597 native blockers plus the one web notification-error blocker. Original
four unavailable external features remain planned despite E1's honest self-UI
passes;22 Mac preflights and native16 remain unaccepted. No all-Settings,
native compile, physical notification, storage-upgrade, supervisor, promotion
or V95 claim. Private authorities are `files/muse-ui-state-ux-e1r-results.json`
and `files/muse-ui-settings-finish-handoff.json`; all prior evidence stays
historical/specific, not blanket current acceptance.

UX-E1 core Settings/onboarding (runtime `77fbfe50`) is a bounded72-ID review:
Settings52, notifications7, onboarding12, shared field/help1. Disposition is
62 self-UI pass,9 exact owner-only planned,1 source N/A; not all Settings/Muse.
Fresh owned first-use disclaimer, Settings card/action/error contrast, stale
Saved entering a failed new form and native Chinese Profile validation have
actual viewed RED/checkpoint/GREEN. Original Profile/MEMORY owners, unknown
responses, safe browser-only signout and tiny owned Git ranges were exercised.
The9 remaining IDs are Settings.more5 (Models/Secrets owners), composite
Models/Host field-help1, unauthorized notification-request error1, Skills
dependent control1 and original package import/export UI1. Protocol package
coverage does not replace the last UI gate; the reused exportable-turn fixture
failed before its loopback model was reached.

47 original CSS-scale deliveries are33 current accepted/10 rejected/4 historical,
1,561,028 encoded bytes, zero withholding. Normal no-env lint/build/six types
and11 maintained protocol cases/374 assertions pass. Five actual native graphs,
758 native and207 resource/project inputs are unchanged; no native compilation,
physical notification, storage-upgrade, supervisor/promotion or V95 claim.
Full2149-ID history is965 pass/573 planned/597 blocked/14 source N/A, not a
blanket current visual score. Native16 and22 Mac preflight dispositions remain
unchanged. Private authority: `files/muse-ui-state-ux-e1-results.json` and
`files/muse-ui-settings-core-handoff.json`. The75-minute timing target was
exceeded; remaining work was stopped at this finite boundary, not waived.

| Feature | Current source boundary | Required packet / existing evidence lane |
| --- | --- | --- |
| Pairing and local Host console | `apps/linux/src/auth.ts`, console scripts, `web/host-console.*`, pairing UI in `web/app.ts` | PA below; existing Host protocol and Mac archive checks; actual Safari/Simulator UI packet |
| Local Host lifecycle | Mac engineering launcher/runtime, authorized local console and owned HTTPS listener | HL below; PA-07/11/13, CN-07 and existing archive/private-CA behavior |
| Connectivity and session recovery | `src/server.ts`, `src/api.ts`, `src/connections.ts`, web events/client and connection settings | CN below; Host protocol, local-connections and workspace packets |
| Host/workspace selection | native Host settings, `web/settings.ts`, workspace context/navigation | Two-Host workspace packet; pairing/session isolation; unsent work guard |
| Conversations and model selection | profile/runtime, web composer/transcript and providers | Existing Client-Host conversation/provider protocol; send/failure/recovery; targeted native/browser review |
| Files and attachments | filesystem, upload/content routes, file viewers/composer | Existing filesystem/media protocol; upload/read/delete-confirmation; interrupted-write and access boundaries |
| Services, login and approvals | VM services/repositories, web prompts/viewer | Existing services/repository/browser protocol; approval deny/cancel/allow; credentials excluded from output |
| Schedules, skills and memory | profile/VM workspace, web capabilities/settings | Existing workspace protocol; create/pause/resume/delete, persistence and missed schedule; targeted UI |
| Personal-agent Todos preview | opt-in Linux Profile Todo state, VM/API tools, web Tasks | PT below; existing workspace/notification boundaries, real rendered creation/edit/complete/conflict/recovery |
| Remote browser and media | page/browser routes, viewer/input and media service | Existing browser/media protocol; real touch/desktop packet; network/closed-page and permissions; no shared Spark workloads |
| Notifications | notifications/push and web presence | Existing notification protocol; foreground/background, revoke and lost subscription; physical-device gate |
| Shared notification inbox preview | opt-in Profile inbox, Host publishers, authenticated read API and web notification view | PN below; existing Push delivery unchanged when preview is off, explicit read/SSE/restart/revocation and actual two-client render |
| Reviewed memory and Skill suggestions | opt-in Profile review records, existing MEMORY/Skill file owners, reviewed publishing and web review page | RV below; maintained workspace packet, exact source revision, no premature activation, visible owner decision/recovery and legacy manual paths |
| Native installation and storage upgrades | native project/runtime, persisted data | Affected native builds and actual predecessor-to-current storage packet; never erase personal state |
| Muse-parity Main chat foundation | default-off Linux conversation role and authenticated API; later workspace shell | MU below; stable Main/Side ownership, concurrent explicit creation, branch/regenerate/delete/restart and off-gate preservation; not a visual-parity claim |
| Muse Data controls | original Linux Host/Profile/files/review/VM owners, paired web Settings | DC below; content-use explanation, passive no-model import/review, complete declared-scope export and protected confirmed/recoverable Reset |
| Muse Connectors | original Services/Catalog/Preferences/Attachments/Secrets/MCP/Browser owners, paired Settings | Muse CN-01–03 and connector CP-05 below; PP/direct network excluded |
| Muse Permissions | original format2 Approvals, trusted submission lifecycle, Browser/API/MCP/page bridge/ScheduleStore | PP/CP-05 plus current DP-01–05 finite direct transports below; full application clients and finer grants remain separate |
| Muse global Search | original visible Pi title/message and public file IDs/text, paired overlay and original controller | GS-01–05 below; no model, index, preparation write or native Search surface |
| Muse message actions | original Linux conversation metadata, canonical visible parts, original Pi input/submission and web composer | MR-01–05 below; emoji React, trusted quoted Reply and actual existing More actions only |
| Muse Spaces completion | original Linux Library semantic records, Profile files, checked PageCalls, Services and ScheduleStore | SP-01–06 below; explicit source grants, atomic notes/checklist CAS, navigation visibility and original scheduled updates |
| Muse current-product state consistency | actual maintained entry/state inventory; gated web dialog/form/menu/feedback primitives | UX-A below; bounded shared foundations and critical callers, not a whole-product or native visual acceptance |
| Muse chart-state packet UX-D1 | original web Markdown/diagram/file/HTML owners and six registered bundled numerical families | Exact92 original inventory IDs in private `muse-ui-d1-plan.json`; actual source-labelled synthetic render/interaction review, not all33 families or native acceptance |

These are change-routing entries, not claims that every feature/device/network combination is accepted. Add detailed cases when work first touches a feature; do not invent pass results for this inventory.

## Muse bounded chart-state packet UX-D1

UX-D3b freezes exactly40 original UX-D IDs, four each for packet, info,
railroad, agentflow, treeView, cynefin, wardley, eventmodeling, usecase and
ishikawa, at clean902fd521. The private `muse-ui-d3b-plan.json` fixes the
inventory hash, exact IDs, original Host/Pi/import/file/Markdown callers,
canonical grammar owners and pre-edit V2 conditions. Actual supported
topology/labels/source, truthful refusal, readable CJK/compact output and
EN/ZH keyboard/touch/zoom/copy/current-caller return require behavior and
delivered-pixel evidence. Info's supported visible title is distinct from
its fixed package-version body; no invented label syntax or visible-comment
claim is permitted. View RED, checkpoint main, then minimally fix the
existing public model/font/native-scale/palette/refusal boundary if needed.
Stop all image opens/retries/recapture at first explicit withholding and
record unviewed gaps. No progress/QR/voice, native16, iOS, physical, V95,
promotion, full33/all92 or whole-Muse acceptance follows from this packet.
Before any production edit, two original RED image payloads were actually
delivered and reviewed: packet's noncontiguous-bit semantic refusal remains
silent ordinary code; info's supported CJK title renders with a fixed version
body whose actual light contrast is3.260528410471992, below4.5. Info also
receives the default guessed font rather than the current System/CJK
measurer. The exact source hashes and honest review chronology are retained
in private `muse-ui-d3b-viewer.json`; a generated source-panel frame remains
unviewed. This main checkpoint precedes the narrow existing-path fix.
The first20-source primary pass also exposes a genuine Cynefin RED:
its fixed central Disorder subtitle is4.421085898598831 against the actual
composited tinted region, despite the ordinary muted token passing against
the container. The original source-correspondent raw image was actually
delivered and reviewed before the next color correction. This checkpoint
preserves the first narrow path change and that exact remaining failure;
it does not claim20 sources or40 rows accepted. Reuse the existing public
foreground theme token for Cynefin subtitles, preserving its geometry,
five fixed domains, source-declared two domains and transition.
The ten critical ZH/light390 sources then reveal a second exact tinted
text boundary: eventmodeling frame01 has3.694519304323394 contrast against
its actual command fill. Its original two-lane/two-frame/01-to02 relation
and CJK data were actually delivered and reviewed before the next change.
This checkpoint keeps the tested Cynefin foreground correction and records
the remaining event frame-ID failure. Use the same existing public
foreground token for eventmodeling's muted labels; do not alter frame data,
entity identity, lane order, relation, SVG shapes or canonical typed owner.
The final minimal renderer source is16 additions/4 removals from902fd521.
Actual30 declared source conditions pass266 primary and191 compact
behavior checks; all20 positive SVGs pass actual composited text4.5 and
semantic nontext3, including line geometry. Info has text-only output,
so semantic nontext and custom version-body labels have precise
canonical-source N/A proofs, not invented shapes or whole-row N/A.
Original confirmed import, missing/transport/empty source distinctions,
renderer transport recovery, both off-mode preservation checks and only13
earlier numeric/temporal/work positive/source-invalidation smokes pass.
Normal no-env lint/build/six types and28 maintained protocols/1407
assertions pass. Canonical typed owners and712ab877 resource are unchanged.
Final source-correspondent pixel review, genuine normal Mac compilation,
actual native/resource/project/agent graph hashes, clean NORMAL package
and actually served renderer/current-client bytes remain delivery gates.
iOS remains explicitly deferred, not passed; storage owners are unchanged.
Those final gates now pass at runtimeb320d73d:758 native files,207
resource/project files and five actual agent graphs are unchanged; genuine
normal Mac compilation and the clean NORMAL Preview package independently
pass. The package retains and actually serves712ab877 plus byte-matched
current client assets. Two in-checkout package preflights were truthfully
rejected before an archive/runtime existed; the final normal invocation
honors the canonical outside-checkout output guard, without changing it.
Exact40 dispositions are40 pass. Viewer use voluntarily stops at39 actual
payloads/656,884 encoded bytes:34 current-UI, one normal-package technical
and four rejected RED images, zero withheld/historical/diagnostic deliveries.
Cynefin's compact left extent plus native-width original viewer extent and
Wardley's real scroll use at most two accepted frames per source; generated
unviewed captures are never relabelled viewed. All18 owned paired runs, two
build caches and59 unselected/unviewed rasters are cleaned; selected raw
RED/GREEN, normal packages/native archive/source/rollback remain.
Private `muse-ui-state-ux-d3b-results.json` and
`muse-ui-other-diagrams-handoff.json` retain the exact40 cases and complete
2149-ID overlay:874 pass/665 planned/597 blocked/13 source N/A, not a
blanket current old33/all92 acceptance. Remaining UX-D scope is precisely
progress/QR/voice29 and native visual16; E–I/features/promotion remain open.
Protected installed310/PID45320/data, parent pointers/counters and old
labels are unchanged. iOS, native16, physical, promotion and V95 remain
unaccepted; missing frozen Muse references block V95 only, not self-UI.

UX-D3a freezes exactly40 original UX-D IDs, four each for flowchart, er,
mindmap, class, state, architecture, requirement, sequence, c4 and block.
The private `muse-ui-d3a-plan.json` records the immutable IDs, original
Host/Pi/import/file/Markdown/diagram callers and pre-edit V2 conditions.
Actual source topology, truthful refusal, readable CJK/compact output and
EN/ZH keyboard/touch/zoom/copy/current-caller return require separate
behavior and delivered-pixel proof. An explicit image-withholding response
stops all further image opens and capture retries; any affected rows remain
unviewed, never retrospectively accepted. No remaining ten diagram families,
native16, iOS, physical, promotion or V95 acceptance follows from this packet.
Before the upcoming root fix, actual payload-delivered original RED shows
flowchart invalid syntax silently left as ordinary code and C4 light-mode
stereotypes at2.9644760775970473 contrast, with396px output reduced to350px.
The source trace confirms these relationships bypass existing Muse public
model/font/native-scale/refusal/palette handling. A separate readable
sequence image is diagnostic, not falsely reported as visible clipping.
Private `muse-ui-d3a-red-viewed.json` preserves the honest pre-fix chronology.
The minimal web-only fix now routes exactly these ten adapters through the
existing gated public-model/System-CJK/native-scale/refusal/palette path.
Canonical typed owners and712ab877 resource bytes are unchanged. Actual30
source conditions and critical10 compact variants preserve exact identities,
cardinalities, classes, actors and edges; original confirmed import, both
off modes, renderer transport recovery and13 earlier positive/source smokes
are bounded dependencies, not expanded state acceptance. Normal lint/build,
six types and28 maintained protocols/1406 assertions pass. Genuine normal
Mac compilation and758 native/207 resource-project/five actual agent graphs
confirm no native/resource change. The normal packaged/served-byte gate,
final original-ID overlay and exact cleanup remain final delivery gates.
Those final gates now pass at runtime58edd1e4: the clean NORMAL Preview
package retains and actually serves the current712ab877 renderer and
byte-matched current client assets. Exact40 dispositions are40 pass;49
actual image payloads total892,524 encoded bytes:41 current-UI evidence,
one normal-package technical image, six rejected images and one diagnostic.
No withholding occurred; the four insufficient inline frames remain
rejected, not backdated. All24 owned paired runs, two build caches and29
unselected/unviewed rasters are cleaned; selected raw proof and normal
archives remain. Private `muse-ui-state-ux-d3a-results.json` and
`muse-ui-relationship-diagrams-handoff.json` retain the complete original-ID
overlay, historical33 applicability and exact remaining scope. iOS,
native16, physical, promotion and formal V95 remain unaccepted.

UX-D2bR continues only the two GitGraph branch-order IDs retained below.
Before any typed edit, `muse-ui-d2br-red-owner-proof.json` verifies the
actually delivered/viewed nonfinite-order RED against current37778713
renderer bytes, original pinned Git parser/db archive members and the
complete canonical build-input digest. This upcoming repair therefore has
real viewed RED beforehand; it does not backdate the previous D2b viewer
deviation. The private D2bR plan freezes finite/representable validation in
the original Git order owner, preserving supported defaults, ties, finite
fractional configuration and topology. Normal pinned regeneration, focused
source/rendered GREEN, original served protocol, normal source/Mac/package
and resource-graph gates remain required; no broad audit or iOS pass follows.
The targeted owner fix now compares each original INT token with its
finite numeric value before spelling is discarded. Exactly representable
orders beyond2^53 remain valid; rounded neighbors refuse with the existing
semantic PeleError. Numeric main configuration retains its supported
finite/fractional/signed Number semantics, defaults/ties and topology.
Normal pinned regeneration is682977 bytes; focused18 actual source cases,
the single critical ZH refusal, normal lint/build/six types and28 affected
protocol cases/1407 assertions pass. Genuine normal Mac compilation and
758 native/207 resource-project/five actual agent graphs identify only the
intended Pele native-resource change. Clean normal packaged/served-byte
proof and new GREEN pixel delivery remain final gates; withholding means
viewerGAP, never success. Earlier D2b30/correction records remain immutable.
UX-D2bR closes exactly those two IDs at runtime03976f87. The clean NORMAL
Preview package retains and actually serves712ab877 renderer bytes,
executes both original invalid-order refusals and preserves safe lane order.
Three tiny original GREEN components were actually delivered through the
same viewer,56,472 encoded bytes, with no withholding or slot-reset
assumption. The viewed pre-fix RED, focused18-case/92-check data GREEN,
critical ZH9 checks,13 unchanged valid/duplicate raw outputs and small
six-family38-check smoke are source-labelled independently. Six owned
runs/build caches and two unselected rasters are cleaned; normal packages,
archives, source and old proof remain. New results/handoff are
`muse-ui-state-ux-d2br-results.json` and `muse-ui-gitgraph-order-handoff.json`.
Prior D2b30 and its chronology correction remain byte-identical; this is
not a full32/92/140 re-audit, native16/iOS/physical/promotion or V95 acceptance.

UX-D2b is restricted to32 original UX-D Pele obligations: Kanban8,
Journey8, GitGraph8 and Swimlane8. The private pre-edit
`muse-ui-d2b-plan.json` freezes the immutable IDs, canonical public models
and original paired file/Markdown plus conversation/import workflows.
These are source-declared diagrams, not task management, live Git,
provider state or calendar integrations. Date/timezone subclauses require
specific canonical-model N/A proof, not invented dates or blanket row N/A.
Empty, invalid, nonfinite or topology-losing input must retain usable exact
source rather than normal blank/coerced output. Actual rendered RED and a
main checkpoint precede minimal fixes. The existing double gate, owners,
checked-delete safety and off/default behavior remain intact. Shared-code
changes require only the earlier six numerical-family smoke, not a repeat
of the accepted28 temporal rows or a full33-family audit. Normal source
gates and medium protocol selection remain mandatory; resource changes
also require pinned normal regeneration, genuine normal Mac compilation
and normal clean packaged/served renderer-byte proof. The explicit
chart-only iOS deferral is not native16, physical, promotion or V95 approval.
The actual source-correspondent RED is retained at
`muse-ui-d1/red-d2b-red-readable-1794830214747-9b31ca88`.
Journey renders a declared NaN score as a normal neutral3; duplicate Git IDs
silently replace an earlier commit and retain a self-parent; empty Journey,
GitGraph and Swimlane produce normal output without data. Empty Kanban
retains code without an explanatory reason. Four original readable images
were actually delivered and reviewed before production edits. The initial
tiny empty-chart crops are unaccepted diagnostics, not visual acceptance.
The first public-model guard now rejects empty diagrams, invalid Journey
scores and Git duplicate/self-parent topology without changing Pele bytes.
Real desktop and compact runs expose a distinct Swimlane lane-label RED:
secondary text on the actual lane band is4.313625571897182 dark and
4.116343557422093 light, below4.5 without rounding. The original dark
Swimlane and light compact long-CJK frames were delivered and rejected
before a scoped public-theme correction. Native glyph inspection confirms
the apparent Kanban/Journey/Swimlane long-label failures are a private
harness raw-XML comparison error: wrapped text is complete, not lost.
Actual adjacent-paint checks then expose light-theme card/tag outlines
at2.9644760775970473 and Swimlane band outlines at2.7102311890136304,
not3. The light Kanban/Git source pixels and earlier Journey/Swimlane
pixels remain rejected for those conditions. A real owned renderer-script
transport abort retains all four exact sources but gives no unavailable
reason; its actual code-only frame was delivered before repair. The
private reload probe initially forgot the original app's normal return
route and is diagnostic, not a product recovery failure. These precede
work-only public border tokens and an explicit Muse renderer-load notice.
Matching GREEN passes all37 explicitly synthetic grammar/data conditions
and critical EN/System1285×736DPR2 plus ZH/light390 coarse/reduced-motion
workflows, with exact source/copy, real keyboard/touch pan, source scroll,
current focus and source-retirement checks. Original confirmed conversation
import/Pi projection and actual renderer transport failure/reopen recovery
also pass. These four families use the existing public parse/model/font
path; original model identity preserves the Swimlane adapter. Work borders
use the existing line token, Swimlane lane labels use foreground, and
renderer-load failure exposes an honest unavailable notice plus exact code.
Current text is at least4.5024948619197485 and actual adjacent nontext
at least4.116343557422093, unrounded. Normal lint/build/six types and the
maintained28 protocol cases/1393 assertions pass. Genuine normal Mac
compilation and all758 native/207 resource-project bytes plus five actual
agent graphs are verified; all native inputs and the682705-byte37778713
Pele resource/typed provenance remain unchanged. No regeneration is needed
or claimed. Full selected-pixel review and a clean normal packaged/served
runtime remain final delivery gates; iOS/native16/physical/V95 stay pending.
The final bounded grammar trace finds two unaccepted GitGraph obligations:
`UX-D-pele-Ib-gitGraph-1-bundled-renderer-state-a72a562` and
`UX-D-pele-Ib-gitGraph-1-bundled-renderer-state-4076eec`.
Actual clean69366011 paired sources with320-digit and unsafe-integer branch
orders still render normal diagrams. Safe maximum9007199254740991 correctly
retains explicit main/early/late lane order; its original pixels and the
nonfinite RED were delivered. `git/parser.ts` converts the supported INT
with parseInt; `git/db.ts` loses the numeric orders when publishing lanes,
so frontend public-model validation cannot recover them. This is a genuine
canonical-owner follow-on, not calendar/date N/A. The unchanged37778713
resource proves it is not introduced by the validated web repair.
Freeze the precise owner-only remainder instead of adding a rushed typed
fork near the45–60-minute boundary: canonical finite/representable branch
order validation, normal pinned regeneration, focused public served-renderer
RED/GREEN, actual native/resource hashes, genuine normal Mac compilation
and a clean normal packaged/served renderer gate are all still required.
The other30 original rows can close at their exact reviewed conditions;
these two stay planned. No other families or prior28 audit were added.
Viewer correction: earlier UX-D2b statements that initial frames were
delivered/reviewed before repair are withdrawn. The first25 image opens
explicitly withheld pixels; later13 current originals and one historical
NaN RED were actually delivered through the same viewer, without resizing,
reencoding, alternate paths or backdating. Actual delivery is50 images:
47 current positive UI, one normal-package technical and two rejected
(one historical NaN, one current invalid Git order). Eleven initial
historical/crop originals remain unviewed. Actual encoded payload is
1,239,720 bytes; generation/open success is not review. Current positive
pixel coverage recovered, but the initial before-fix viewer chronology
gate was not met and remains an explicit process deviation, not a waiver.
Bounded disposition is30 current-condition passes and two planned owner
rows, not all32 completion. The full2149-ID replay is792 pass/747 planned/
597 blocked/13 source N/A; prior33 and prior28 keep their original labels.
Both independent off gates/default, current six-family38-check smoke,
normal Mac package/served bytes and exact owned cleanup are recorded in
`muse-ui-state-ux-d2b-results.json` and `muse-ui-work-charts-handoff.json`.
No persistent owner/schema, Pele resource or native project changed;
no storage-matrix rerun, iOS/native16/physical, promotion or V95 acceptance.

UX-D2a is restricted to28 original UX-D renderer obligations: Venn12,
Gantt8 and Timeline8. The private pre-edit `muse-ui-d2a-plan.json` freezes
their immutable inventory IDs, canonical grammar, source semantics and V2
workflow. It uses the original paired Markdown/file/chart/source pipeline,
not analytics/provider fixtures. Timeline labels are declared-order text,
not parsed dates; Venn sizes are relative areas with documented grammar
defaults; Gantt dates and dependencies must remain truthful. Empty/error
output needs usable exact source, not a successful blank SVG. Only these
three families receive state acceptance; shared changes require the earlier
six numerical-family regression checks. New Muse frontend remains double-gated.
Resource changes require pinned typed regeneration, normal Mac compilation
and normal packaged/served renderer-byte proof. The explicit chart-only iOS
deferral grants no native16, physical, promotion or formal V95 acceptance.
The first actual paired RED is retained at
`muse-ui-d1/red-d2a-1794825817919-06a94abd`: explicit Venn zero draws a
positive circle, invalid Gantt duration becomes zero-duration normal output,
and empty Timeline draws a successful blank SVG. These three original
CSS-scale images were delivered and viewed before any production fix.
Gantt unknown dependency, impossible date, reversed range and nonfinite
duration also produce misleading normal output. The private harness's
trailing fence newline comparisons are diagnostic test errors, not product
failures; canonical Markdown removes that delimiter newline. This checkpoint
precedes both the surgical chart repair and corrected matching GREEN.
Matching current behavior passes41 explicitly synthetic data/grammar conditions
plus the critical EN/System and ZH/light390 keyboard/touch/source/scroll
workflows. Canonical Gantt scheduling now rejects invalid, unresolved,
unanchored or reversed inputs; declared/default ISO dates and Unix seconds
remain truthful. Venn zero, missing, nonfinite and unrepresentable area input
is explicit source-preserving refusal, not a coerced circle. Timeline remains
literal declared-order text, never an invented calendar/provider scale.
Normal pinned regeneration produces682708 bytes,
`d72e451e04413c68b12512f0130c69769fe3012df0601cef9fd290e66fadf181`.
The original28 protocol selection passes1392 assertions; normal lint/build/six
types, genuine normal Mac compilation and758 native/207 resource-project
hash checks pass. Only Pele changes within native inputs; five actual agent
graphs remain identical. Clean normal package/served-byte proof and final
viewer acceptance remain delivery gates, not inferred from these checks.
Actual viewer review rejects the current Venn long-CJK image: region labels
overlap despite fitting the outer SVG. The unchanged clean3b03c214 image is
preserved, and `red-d2a-cjk-red-1794827499917-04c7cf0b` reproduces the real
22.879974365234375×5.6199951171875 glyph-bound collision before repair.
Use the canonical existing fixed-width label fitter, not SVG rewriting or
smaller text. Earlier behavior-only GREEN is not this row's visual acceptance.
The canonical existing `fitLabel` now wraps only region labels that exceed
their measured room. Set geometry, values and font sizes are unchanged;
Venn render complexity remains49 decisions. Matching actual glyph bounds,
all41 data conditions, critical compact/touch/source states, original off modes
and six-family smoke pass. The final normal regeneration is682705 bytes,
`37778713ca632e2aaaa2e3b21f85430f3fd44cb9968245743590f0acde0ea90b`.
Normal lint/build/six types, normal Mac compile, current native/resource hashes
and the maintained28-case/1394-assertion protocol packet pass again. The earlier
d72 package/proofs retain their original source labels; a new clean normal
package and actual final pixel review are still required for this fitter.
Final layered-paint review finds a separate Venn contour RED: the first
circle stroke under the later circle's20% fill is2.892085739968626 against
their actual overlap region, not3. The actually viewed blue/orange source
pixels and `red-d2a-boundary-red-1794828861337-f995c7e0` remain rejected for
that condition. This precedes a Venn-only existing-theme-token correction;
outer-SVG/container-only contrast is not accepted as composited proof.
The existing teal chart token now applies only to Venn's first series through
Pele's public theme variables. Actual dark/light layered-neighbor contrast,
all41 original-condition datasets and critical compact/interaction states pass;
Gantt/Timeline, off modes and the earlier six numerical families are unchanged.
Normal lint/build/six types and28 maintained protocol cases/1392 assertions
pass. Pele/resource/native inputs remain the already Mac-validated37778713
bytes; final current static-package bytes and six bounded colour frames follow.
UX-D2a closes exactly28 original IDs at runtime `cba9ae39`: Venn12,
Gantt8 and Timeline8. All41 synthetic data conditions, critical real
keyboard/touch/pan/scroll/source/return states and current composited roles
pass; unsupported date/unit/legend clauses have narrow canonical-source
proof, never blanket row N/A. Current normal packaged/served renderer and
static-asset bodies match the clean runtime. iOS/native16/physical/V95 remain
unaccepted; no storage/owner/authority change or promotion is implied.
Actual viewer accounting is67 deliveries:60 accepted evidence records
(56 current-condition UI, one normal-package technical and three
historical-only records), seven rejected,1,531,456 encoded bytes. One of the
56 is explicitly unchanged-focus-only, not old Venn-palette acceptance.
The60-minute aim was exceeded; the bounded75-minute workstage and1.5MiB
image target are not conflated. Exact owned cleanup and independent2149-ID
replay yield762 pass/777 planned/597 blocked/13 historical source N/A,
not selected-count addition or all92/current33 acceptance. New authorities
are `muse-ui-state-ux-d2a-results.json` and
`muse-ui-temporal-charts-handoff.json`; parent pointers/SQL and old labels stay
unchanged. This final delivery changes documentation/evidence only.

The UX-D1R continuation is restricted to the exact59 unaccepted IDs frozen in
private `muse-ui-d1r-plan.json`; the prior33 accepted IDs and original inventory
remain immutable. Assess canonical1.6.0 public parse/model-validation, render,
configuration and font-measurement APIs before requiring a resource edit.
Review retained source-correspondent pixels rather than recapturing unchanged
states. Chart resources remain unchanged without an explicit chart-only native
gate decision; the atomic-deletion exception does not apply.

UX-D1R closes those exact59 web obligations at runtime `bf49145e`, not another
92-row audit or all33-family/native acceptance. Public parsed-model validation
rejects unsupported/nonfinite/no-record/zero-area input with unchanged usable
source; loaded-font measurement and native-scale real scrolling preserve CJK
labels and XY legends. Necessary canonical typed fixes are limited to Sankey
Unicode/strict amounts/link-text-node contrast and multiseries radar
geometry separators/dashed legend. The original complete upstream1.6.0 build
first reproduced immutable `b82d1bcd`; the regenerated682534-byte resource is
`09b690376c075c1ca11d4051fe20f211a9d05590e4bfbfd1d2028a8501d00769`.

Current numerical258, actual compact overlap/right-scroll, source38/System38,
font recovery10, numeric edges40, real form14/import6, load recovery5 and
original HTML43/53 checks pass. The original maintained medium protocol packet
passes28 cases/1381 assertions; normal no-env lint/build/six types pass. Five
actual native agent graphs are unchanged, but the758-file/207-resource-project
inspection correctly identifies Pele as changed. Genuine normal
`ai.openox.host.local` Mac compilation and an actual clean normal Personal
Preview package/launcher verify packaged and served renderer bytes; relocatable
asset names do not change executable bodies. Only this chart repair has explicit
approval to defer iOS compilation; iOS/native16/physical/V95 remain unverified.

Exactly delivered readable original pixels, including small source-correspondent
pages with verified unchanged RGBA, are recorded in new private
`muse-ui-state-ux-d1r-results.json` and `muse-ui-chart-finish-handoff.json`.
First25 withheld opens are withdrawn, not counted as review. Complete delivery
used2634548 encoded bytes and exceeded the approximate1.5MiB and timing targets;
no within-budget or short-duration claim is made. Prior33 historical passes,
original source/image labels, atomic-owner evidence and parent counters remain
unchanged; no blanket current-pixel inheritance or all92/whole-Muse claim is
made. Original-ID overlays, including atomic5/C2b/C3/C3R/D1, reduce the2149-row
historical ledger to734 pass/805 planned/597 blocked/13 source N/A. No owner,
schema, encoding or execution-authority change requires a storage-upgrade rerun.

Baseline `b9316914` follows closed C3R. Before production edits, the private
`muse-ui-d1-plan.json` freezes all20 original Markdown/diagram/file/HTML rows
and12 original rows each for pie, quadrantChart, xychart, sankey, radar and
treemap. Original inventory SHA-256 remains
`142c73fcafeb909aaedc1fa783afe3172ba7eaea8594cfaf276ffa771d6e2047`.
Use the existing paired private gym and maintained protocol runners.

| Workflow | Setup and actions | Required visible result and invariants |
| --- | --- | --- |
| D1-NUMERIC | Original paired public Markdown file; exact current renderer DSL; valid/invalid/long-CJK/zero/empty/missing/single/negative/extreme/multiple inputs | Accurate units/range/source, no false normal or missing-to-zero conversion, usable focusable exact-source alternative and non-color values |
| D1-GLUE | Original file/conversation/link/image/frame and nested diagram viewer; keyboard, touch, source/copy, real zoom/pan/scroll, close/late-source replacement | Current source and original caller focus preserved; real loading/failure/recovery/cancel, no unavailable-source substitution or OS clipboard effect |
| D1-HTML-GUIDANCE | Original sandboxed public HTML/SVG with explicitly synthetic input, table and provenance | Exact source/units/invalid/missing states agree; original approval/form/page/epoch boundaries preserved, not arbitrary future output certification |
| D1-DEPENDENT | Both Muse gates and ordinary/personal-only off; affected file/sandbox/capability protocol checks | No new owner/store/renderer; native graph plus actual resource/project inclusion/hash proof; normal lint/build/six types |

Actual baseline six-family paired RED is retained privately at
`muse-ui-d1/red-red-1794802084393-950acaee`. All six render valid charts but
expose no usable keyboard-focusable source alternative; actual pie render and
viewer pixels were delivered and viewed. Pointer-pan observations require
matching fit/zoom geometry before they can be classified as product defects.
Separate canonical1.6.0 numerical probes are syntax/SVG diagnostics, not
rendered acceptance. Genuine bundled parser/render defects must retain exact
blocked IDs if native validation is unavailable; the atomic-deletion iOS
exception does not authorize chart-resource changes. Foreground V95 remains0.

First wrapper checkpoint adds double-gated inline/viewer exact-source controls,
keyboard-scrollable source, and exact-source replacement focus return. Original
renderer CSS variables are applied through the SVG root DOM API, not regex
output patching. Six-family interaction68 and actual load-failure/reopen5 checks
pass; source and failure pixels were actually viewed. Normal lint/six types and
build pass. Actual five native input/output graphs,758 tracked native files and
207 resource/project files match `b9316914`, including Pele's original hash.
No native compile or storage/atomic campaign is claimed.

Further actual RED is preserved in private `red-audit-1794802540942-f30e5bc0`,
`red-audit-1794802677878-5675e113`, `red-lifecycle-1794802677944-230984e8`
and `red-resize-1794802677784-2cefb5b9`: actual SVG text contrast3.8550701524817583
on dark blue and2.5452396422570263 on light orange, stale open-viewer System
theme, and desktop-width cache shrinking compact text. These are not accepted
chart states. Protocol selectors must include the original runners' conversation
setup prerequisites; omitted prerequisites are harness failures, not product
failures or passed checks. The preceding documentation checkpoint's commit-body
LOC estimate was35; its actual reviewed diff was27 added documentation lines.

Second wrapper checkpoint fixes container-width cache keys, native-scale
horizontal recovery at the renderer's real minimum width, and open-viewer
System theme refresh. Supported theme variables correct only the six selected
numerical families; other27 families are not a palette acceptance claim.
Actual six-family theme38, compact22, dark/light SVG38+38, original sandbox
handoff9 and maintained protocol28/1383 checks pass. Normal lint/build/six types
and actual five graphs plus758 native/207 resource-project byte comparisons pass.
Further six-family actual source-owner replacement RED is retained privately at
`red-source-1794803504032-dd385a15`: the old viewer survives a real source
overwrite and cannot return to its surviving original file control. Fix this
local viewer lifecycle before accepting source-unavailable conditions.

Third wrapper checkpoint retires the open diagram when its real source owner
removes/replaces that source, restores the exact surviving file control, and
disconnects its local observers. Six actual original-owner replacement38 and
System lifecycle38 checks pass; normal lint/build/six types and native graph/
resource comparisons pass again. Original source labels and prior native
numerical defects remain unchanged. Actual standalone HTML loading is now RED:
`red-html-1794804121903-8797086f` holds the genuine frame request and exposes a
blank white surface without loading feedback. Source-correspondent canonical
plot/table fixtures otherwise pass37 checks; nonfinite author validation is
explicitly not a canonical renderer fix or arbitrary future HTML certification.

Standalone HTML loading now uses the original source-height acknowledgement,
existing native loading copy/status and an opaque themed surface. Actual
HTML loading/access/late-close40, six-family trusted-touch94, final source-role92,
EN-light80/ZH-dark80, three off-mode9+9+9 and original off HTML6 checks pass;
normal lint/build/six types and28 maintained protocol cases/1382 assertions pass.
Further real OS/symlink-denied reader RED is explicit in
`red-html-1794805147437-2c87cc2b`: original HTTP400 EACCES/symlink refusals still
look like transport failures. Existing Files already has the correct trusted
denial predicate; align only this original viewer caller, without changing
permission/source/API authority.

The original viewer now uses that existing trusted denial predicate, preserving
private-source404 and ordinary/off behavior. Actual EN/ZH original OS/symlink
denial43+43 checks and native44px recovery pass, with matching readable source
error pixels viewed. No owner/API/permission/storage changes are involved;
normal lint/build/six types and native graph/resource proofs pass again.
Final per-ID rendered review and exact unviewed/native-blocked remainder are
recorded separately; no blanket92/all33/native/whole-Muse acceptance follows.

Delivery audit correction and finite handoff: the first25 D1 image opens
explicitly withheld their pixels. All earlier D1 checkpoint wording that
called those opens viewed/accepted is withdrawn by the independent
`muse-ui-d1-viewer-corrections.json`; capture/source labels remain unchanged.
Only41 actual image deliveries count:33 accepted,7 rejected,1 diagnostic.
Exact92 original IDs are33 pass/20 blocked/39 planned, not full closure.
Actual compact quadrant/XY CJK clipping and overlapping XY line/bar contrast
remain open; standalone DOM checks do not override the rejected pixels.
Normal clean-runtime lint/build/six types,28 original protocols/1382 assertions,
five native graphs and actual758 native/207 resource-project byte comparisons
pass at `5f2294fb`; native compile/physical UI and formalV95 remain0.
Exact cases, retained unviewed evidence, native prerequisites and cleanup are
in private `muse-ui-state-ux-d1-results.json` and
`muse-ui-data-charts-handoff.json`. Prior C2b/C3/C3R evidence and parent
pointers/counters are unchanged; later D families and E–I remain separate.

## Muse shared state foundations packet UX-A

The source inventory and per-state evidence live privately in
`muse-ui-state-inventory.json` and `muse-ui-state-foundations-handoff.json`.
Inventory is not execution or screenshot review. Preserve Muse's observed
IA/tokens/system fonts; no replacement dashboard, font or chart library.

| Case | Boundary | Required outcome |
| --- | --- | --- |
| UX-A-01 | Original Schedule publication rejection → shared feedback | Readable localized error, original technical details retained; no covered header or controls |
| UX-A-02 | Root, nested form, refreshed sheet, compact Settings and file viewer | Retained layout space; late errors safely dismiss obscured menus without changing the current source |
| UX-A-03 | Selected conversation → menu → destructive confirmation | Named, readable object/range; safe cancel/Escape/backdrop and touch target; only explicit confirm deletes |
| UX-A-04 | Skill form → real validation refusal → corrective save | Named/labelled fields, localized readable error/focus, retained multiline input and original-owner save |
| UX-A-05 | Automation menu → Watch form → close | Actual initiating control regains keyboard focus, not a removed menuitem or body |
| UX-A-06 | Original conversation's long file menu | Viewport-bounded real scroll; Home/End/Tab/Escape, actual44px touch targets and original-source return |
| UX-A-07 | Dynamic Schedule form, invalid values and held submit | Busy feedback/actions remain visible; one request, pending close refusal and original paused result |
| UX-A-08 | Dirty Watch close, pointer drag/backdrop, actual transport failure | Preserve/discard explicitly; retain failed draft, never automatically replay an uncertain write |
| UX-A-09 | Nested Schedule edit and real peer/SSE refresh | Restore the replacement opener DOM node and genuine nonzero source scroll |
| UX-A-10 | Distinct original Space removal caller | Show selected names and exact registration-only scope; safe initial focus; retain original files/unrelated Spaces |
| UX-A-11 | No automations vs actual read failure/retry | Distinct no-items/error states and real next actions, no success-shaped empty fallback |
| UX-A-12 | Ordinary/off and affected original-owner boundaries | Existing navigation/data/request semantics retained; native inputs proven unchanged or both native builds required |

Bounded acceptance: clean `94be05f0` passes105 paired checks/54 captures,
the focus probe, two off modes and actual SP/permission/epoch dependents.
Clean `d3dcd56a` adds3 actual touch checks:40px RED→44px GREEN, original
last-file selection and source return. Its exact one-selector correction affects
only coarse open generic menus; base captures retain their real source labels.
12 original protocol cases/393 assertions, lint/six TS projects/build and all
five unchanged native input/output graphs pass; no native waiver or promotion.

The private inventory has2,149 concrete source/state/critical-variant rows:
74 actually viewer-reviewed states/72 unique visuals,1,451 planned,623 blocked
and1 explained N/A.12 workflow contracts remain separate from per-state rows.
EN/ZH × dark/light × desktop/compact, actual unknown/proof/focus/scroll/touch
evidence is source/hash-labelled; encoded viewer payload is1,561,880 bytes.
UX-B–I retain finite case IDs/fixtures/prerequisites, including Main-specific
deletion, bound-update removal and broader custom-field contrast. All33 actual
bundled chart/diagram types are inventoried; chart-state viewer acceptance is0.
Shared changes do not pass all123 callers or all states. Formal foreground V95=0.

## Muse chat state packet UX-B1

The private `muse-ui-chat-caseplan.json` maps the bounded paired Main/Side,
composer/message and original request/handoff workflows to exact inventory IDs.
Start with `UX-B-CHAT-MAIN-DESTRUCTIVE-RANGE`: original Main role, selected
object/files, independent Side/drafts, safe cancel, held/failed explicit delete
and no automatic replacement or model work. Capture actual failures before UI
edits; require matching owner-backed recovery and individually viewed variants.
The213 source/state declarations are plans, not213 accepted states.
Search/Agent (`muse.ts`/`search.ts`,89 rows) remain UX-B2; chart/diagram rendering
remains UX-D. Results belong in the separate `muse-ui-state-ux-b1-results.json`;
the original inventory and74 UX-A reviewed source labels stay unchanged.

Bounded source acceptance on `64a22c67`:73 individually viewer-reviewed
concrete states/75 evidence records (67 direct,6 original integration boundaries),
72 unique viewer derivatives and74 unique original rasters.
Only22 exact inventory source/state rows are complete;191 B1 declarations
and89 Search/Agent B2 rows remain planned. These measures are not additive.
Actual RED/GREEN fixes cover Main scope/focus/pending and immediate/late
deleted-row resurrection, retained original form values, duplicate live Done,
single model-error disclosure, live/nested-Viewer feedback space and scoped
contrast/CJK copy. Original owners, refs, leases, limits and off behavior remain.
19 distinct maintained protocol cases pass, with recorded impact reruns;
lint/six TS projects/build and five actual unchanged native graphs pass.
No native-app, storage-upgrade, chart or foreground V95 acceptance is implied.
The separate results/manifest retain every real source/hash, exact crops,
native glyph evidence, diagnostics and unexecuted variants. Actual encoded
viewer traffic is1,611,832 bytes (~1.54MiB), including39,352 invalid projection/
crop diagnostic bytes; useful reviewed evidence is1,572,480 bytes. Clipboard
result execution and unselected/composite variants remain explicit gaps.
Exact owned Host/browser/cache and unselected-raster cleanup is indexed in
`muse-ui-chat-states-handoff.json`; protected Preview is unchanged.

The separate UX-B1R pre-edit plan initially traces the exact191 remainder declarations:
128 applicable conversation/composer/request obligations and63 explicitly routed,
still-planned original Library/files, Search/Agent, connection, automation and
ordinary/off obligations. Private `muse-ui-b1r-caseplan.json` retains every ID,
actual caller route and prerequisite; it does not change the immutable inventory.
MS-03/06 and original request-choice recovery now include actual held attachment
delivery after Main→Side navigation, failed initial sidebar loading/retry, and
failed custom-choice transport. Their real RED/GREEN checks preserve original
file/chat identities, independent drafts and existing owners; no automatic replay.
The same bounded pass reproduces menu Escape losing its replacement header
opener after actual peer/SSE refresh, and sub-threshold original quote-loading,
unknown-send and stale-source text. Existing identity-aware focus return and
Muse-only contrast rules correct these exact conditions, not native/off styling.
Actual compatible `.chat` import also exercises passive compacted-context and
referenced-service notes, long-summary scrolling and unchanged service authority;
its original note text receives the same narrowly gated contrast correction.
The new sidebar retry also receives the existing44px coarse-pointer minimum
after a real compact touch-target RED; desktop geometry is unchanged.
The actual CJK sidebar no-match label uses the existing readable secondary
token after its normal-text3.2605:1 RED; ordinary/off labels are unchanged.
An actual held/failed existing Main cold read exposed a blank transcript.
Muse now shows original read progress or a local failed-read/retry state with
technical details collapsed; retry only rereads the same original conversation.
Cached valid content and ordinary/off presentation retain their existing paths.
Committed-lost branch/rerun/Edit replies now explicitly identify an unverified
result and the original Main/Side inspection route; raw transport details stay
collapsed. The original mutation is never automatically repeated.
The original missing-chat404 also uses Muse-localized unavailable copy; ordinary/
off text and original no-recreation behavior remain unchanged.
The exact original32MiB upload refusal is localized only in Muse; the real
Host413 limit and English/off bytes are unchanged.
Actual late-upload control visibility exposed compact textarea clipping; Muse
resizes only when its controls change available width. Confirmed reruns retain
the independent draft through the existing backup maps without overwriting newer
destination work. Unknown/404 originals keep local text/files at the exact
unavailable source with Send/Attach disabled, never guessed into another Main.
Keyboard submission while the original quote is still loading reports checking,
not a changed/deleted source; actual stale-source refusal remains separate.
Muse also refuses an11-file message before the unchanged original10-file owner
limit can truncate it; correcting the selection sends the exact remaining files.
The same real compact correction exposes the last file through bounded touch
scrolling and an actual44px removal target; visible glyph size stays unchanged.
Original form-dialog network failures use the same Muse-localized honest result
copy as the existing feedback helper; English/off bytes and retained inputs stay.
The actual conversation-owned Browser loading/gone labels use the same readable
Muse text token after4.3136:1 REDs. A service-owned login page surviving chat
deletion is recorded as retained, never falsely labelled closed.
Gone-source Viewer close restores a connected current control. Actual device
revocation tears down only its local Viewer presentation before pairing; it
does not close independent original service/account pages or replay actions.
Confirmed original-chat404 retires only that request's handoff footer. Retained
service pages remain live; gone Browser pages hide decoded/broken frames and
disable page-input controls, without guessing another request or outcome.
The exact expanded inline execution step (not Agent Activity or an offscreen
primitive) receives readable secondary text for its technical name after a
3.2605:1 compact-light RED; original trace/error ownership is unchanged.
Exact original model-readiness and message-owner-conflict errors use gated native
Chinese copy; their English and ordinary/off strings remain byte-for-byte unchanged.
Active composer Send/Stop uses the existing pressed-accent token after an
actual2.99978868018584:1 nontext RED; neither the glyph nor its surrounding
button contrast is rounded up. The original owner-backed Stop action is unchanged.
Bounded B1R runtime acceptance is `17e21b9f`:118 exact original obligations pass,
72 remain planned in their actual owning packets and one generated import-summary
field-validation variant is source-proved inapplicable because that summary has
no input/textarea/select or fields array. Invalid ZIP/stage and missing-model
refusals were executed separately, not substituted for field validation.
Private `muse-ui-state-ux-b1r-results.json` retains all191 original IDs/routes,
conditions and direct evidence; `muse-ui-chat-remainder-handoff.json` indexes it.

The actual reviewed selection is161 concrete execution records:153 edge-state
records plus8 freshly reviewed EN/ZH normal-send/waiting/streaming/stopped
dependents,160 unique original rasters,152 indexed layout derivatives,
59 selected readable review pages and8 directly viewed original composer images.
Those are separate overlapping measures, not additional source obligations.
Earlier quota-withheld image opens do not count as review. Older composer
glyph paint is not final color proof: the eight current images and their exact
final component hashes supersede only that token; old sources remain labelled.
All644 measured role records pass their unrounded original thresholds; the
minimum4.5-threshold text ratio is4.5024948619197485. Current active glyph ratio
is4.04229832517911; button/surround is3.2650019361656972 dark and
3.5788676742749264 light. Indexed pages do not certify color or native glyphs.

The full selected edge executions are47 mode/locale runs with531 explicit
checks; final token-only shared-caller and both-off checks are separately
recorded, not replacements for that broader packet. The final27-case/1,351
and12-case/1,007 maintained protocol selections overlap:28 distinct cases,
not39. Build/lint/six TypeScript projects and five actual unchanged native
input/output graphs pass. No native compile, storage625/full125 rerun or
native/physical, actual OS Clipboard/Share/account/provider acceptance is claimed.

The72 routed obligations form14 finite workflow groups:37 Library/context,
4 Search/Agent,8 connection/startup,3 Connectors/catalog,7 original automation,
4 OS Clipboard/Share and9 ordinary/off/capability compatibility. Their exact
IDs/prerequisites remain planned; the original89 B2 IDs are unchanged.
Normal Viewer-ready, actual Browser-owner closure and session revocation are
executed; independent retained service pages are never called closed.
The first-run onboarding disclaimer contrast remains an unaccepted UX-E
boundary. B2/C/D/E/F/G/H/I continue before new independent Muse features.
Original22 Mac-preflight planned,4 unavailable-UI planned and597 native-blocked
corrections remain unchanged. Formal foreground V95 and chart acceptance are0.

## Muse Spaces packet SP (V2 owner contract)

Both Linux/web gates are required. The original `ox.library` version1 gains
optional semantic placement/order/visibility and explicit source grants; old
records retain their pin interpretation. File bytes and mutation receipts stay
in ordinary original-owner JSON files, never a second private content store.
The detailed pre-production dispatch/bounds contract is the authoritative
business `plans/personal-agent/muse-spaces-completion-slice.md`.

| Case | Setup / action | Observable invariant |
| --- | --- | --- |
| SP-01 | Original Spaces/old pins → sidebar/main/hidden/order, zoned weekday/date/cross-midnight/DST windows, reload | Pure navigation projection, Library always available, no focus change/model/job; hidden is not revocation |
| SP-02 | Explicit original HTML and notes JSON grants → two frames/clients read/write/check/uncheck/cancel/revisit | Original atomic source CAS and embedded bounded receipt; no false success/replay, no private/path/foreign/cross-Space authority |
| SP-03 | Original selected API/web/MCP connection grants → real invocation, account/definition/disconnect/Deny changes | Current connector proof and original downstream policy before dispatch; real source/time/error, not cached-as-fresh |
| SP-04 | Original paused ScheduleStore task bound to Space/code/data grant → owner enable/run/stop, model fixture commit/no-commit | Original submission/start/tool/site gates; actual file receipt proves success, no model means unavailable, no second queue |
| SP-05 | Held approvals/writes, peer CAS, I/O errors, old code/frame/deletion/Reset | Zero stale mutation, fixed epoch and original busy admission; no append/toggle replay or resurrected bindings |
| SP-06 | Paired dark/light/ZH/compact/off UI and real X-written package → Y writes/off/relaunch | Stable controller/workbench/frame/drafts and complete original-owner/authority retention; reference-blocked deep views, no unsupported95 claim |

SP-01–06 bounded Linux/web source acceptance is GREEN at8e247397. Both flags
remain required; this is not full Muse/native/resource/foreground95 acceptance.
The SP dialog/state viewer pass also requires borderless shared Muse tabs,
truthful source-grant availability and no stale Saved toast over an uncertain
notes result. Native gray inactive tabs were observed in the actual2632229e
paired Space capture; their computed style is an explicit UI reproducer.
Own management-close must refresh the original action revision without
recreating its frame. Space removal must show real bound original tasks and an
explicit default-off stop choice; original files and tasks are not deleted.
An original data file without a tracked Space receipt is not necessarily empty;
source provenance must not label preexisting notes as an empty file.
Own revision refresh must return keyboard focus to the current original opener
without moving focus out of another active dialog, frame or draft.
Connection presentation must distinguish a retained grant record from current
original definition/account proof; source changes and disconnect are not a
current Space grant merely because its domain still matches.

| Gate | Actual evidence |
| --- | --- |
| Current owner/prerequisites | Frozen125 cases/4445 assertions; final focused20 cases/498 assertions include late ordinary-tool binding, original app files and ordinary schedules |
| Real persistence/faults | Two frames/clients, original file CAS+receipt, reload/revisit, stale peer/input/code/alias, actual EACCES/journal recovery, original read/action Deny, old epoch and no replay |
| Real connected updates | Original API/selected Browser account/OAuth MCP fixtures, source/account/definition/disconnect/Deny; original scheduled submission/file commit, no-commit, no-model and actual running stop |
| Current paired UI | 28 checks/52 captures/4 controlled model requests/zero page errors; original Library and context/Main-draft/attachment packet passes, PP10 workflows/198 checks |
| Time/epoch | Actual foreground clock crosses next-minute window with the same frame/focus/draft and zero task/model; actual confirmed Reset rejects late old data/editor resurrection |
| Viewer | 80 per-state reviews/76 unique CSS-scale artifacts, including corrected EN/ZH I/O/data-action errors. Old53b1 images retain their source; current8e recapture is separate. Total encoded image budget1,572,076 bytes including initial RED views |
| Storage/package | Actual clean X1fcc93c2 (production inputs equal a852) writes before →Y8e ordinary Space/data/connection/schedule writes →off original writer →Y relaunch:6 rows/625 checks,10 controlled model requests and2 actual HTTPS source reads, no automatic replay |
| Preservation | Nine stopped logical tables, complete original views/files/auth/Secrets; only declared original policy/connection metadata and the chosen data file change |
| Source/native | Lint/six TypeScript projects/build pass; five actual native input-graph hashes and output hashes unchanged. No native build or Local.xcconfig waiver |

Private exact contracts, commands, hashes, per-state fixture/artifact/review/fix
status and cleanup are in `muse-spaces-handoff.json` and its viewer/storage
manifests. Source uses the original run binding at ordinary tool dispatch and
inside original filesystem/Library serialization; no separate Space queue,
private API surface or standalone fine-task allowlist was added.

Manage UI exposes the default notes/checklist slot; the typed owner contract is
bounded to4 slots and this fixed schema, not arbitrary private databases.
Original task request/config toasts can transiently overlap headers; explicit
task/file-proof rows remain authoritative. New generated-space deep foreground
Muse references remain reference-blocked; charts are not present/not applicable.
Physical touch/VoiceOver/native/WAN/24h, real provider quality, pressure,
fsync/power-loss and installed-entry promotion are unrun. Formal V95 remains0.

## Muse direct protocols packet DP (V2 owner contract)

DP replaces the earlier PP-04 unavailable projection only in double-gated
Linux/web. Original format2 action policy keys `ox.network.protocol.<id>` own
eight explicit default-Off gates. A confirmed revisioned `operation:protocol`
uses the original permission receipt/CAS path; Reset all restores Off. Existing
ordinary writers retain keys and metadata, not a second network policy.

The original VM exposes Linux-only checked `ox.network.exchange` and
`ox.network.resolve` contracts. Exchange is deliberately finite: one TCP/TLS
connection or UDP request, optional base64 input, bounded receive, then close.
It is not a persistent socket API, shell or complete SSH/SMTP/database client.
TCP port classification is22 SSH;25/465/587 SMTP;110/143/993/995 mailbox;
1433/3306/5432/6379/6380/27017 database;20/21/989/990 FTP; otherwise TCP.
UDP uses its separate category. Raw53/853 are refused: structured DNS only.
These are transport/port rules, not application deep-packet inspection.

On permits a fresh per-exchange Approve/Deny, never a task/Always bypass even
when the technical global policy is Allow. Explicit original Deny still wins.
DNS On permits structured A/AAAA/CNAME/MX/NS/SRV/TXT queries without an extra
connection prompt; stronger explicit original action/global policy still
applies. Internal HTTP resolution is unchanged.

Each request requires a UUID, original active task, current protocol and policy
lease. Before any socket/query dispatch the original policy owner atomically
spends the UUID in its existing private request receipts. It stores only task/
action identity, never query/payload/value hashes. A spent UUID is never
replayed, including after normal restart; it is an attempt proof, not remote
application success. No new durable queue or model loop is introduced.

Limits:4 active I/O requests,20 I/O admissions/minute,5000 original shared request
receipts; exchange input16KiB/output64KiB,timeout100–10000ms; structured DNS
name253 ASCII hostname bytes,7 record types,64KiB decoded result,one retry-free
resolver attempt. Actual endpoint IPs are checked and pinned through the
original public-address boundary; private/loopback are allowed only by exact
existing test-origin configuration. TLS keeps real certificate verification.
Abort, expiry, policy publication, VM close and Host epoch close exact owned
resources; timeouts/partial output never imply remote application completion.

| Case | Setup / action | Observable invariant |
| --- | --- | --- |
| DP-01 | Normal paired Host, eight Off gates → confirmed enable, stale/replayed change, Reset | Original policy truth, CAS/proof and actual Off; no raw Node/network globals |
| DP-02 | Owned real TCP/TLS/UDP endpoints → Off, Deny, Approve, global Allow, repeated UUID | Zero denied dispatch, actual bounded bytes, per-connection confirmation and durable no replay |
| DP-03 | Owned structured DNS server → Off/On/TXT and malformed/raw DNS | Real query only when permitted, no extra default prompt, no arbitrary DNS packet bypass or query/payload audit |
| DP-04 | Held I/O, revoke/cancel/peer/epoch, invalid/full/I/O policy and budgets | Actual close/refusal, no late bytes or retry; unchanged original HTTP/Browser/task gates |
| DP-05 | Settings eight real toggles/confirmation/unknown/recovery, actual predecessor→ordinary writes→second launch | Actual viewer review, off-mode/native/input preservation and exact auth/content/secret retention |

DP bounded source acceptance is GREEN: owner/runtime9effe1d2, with only the
subsequent Chinese literal correction atb4414a5a. Use the maintained services
protocol runner and existing private paired gym harness; all network fixtures
were owned Mac loopback, not external accounts or shared Spark/MyGPT.

| Gate | Actual evidence |
| --- | --- |
| RED/GREEN | Reachable82e741ee →1f8cd678 →e1ddf752 →c93e9110 →81ffe8e6 →eff731af →9effe1d2; narrow CJK7e3cfc0f →b4414a5a |
| Protocol/dependencies | 81 cases/3342 assertions; after the null-origin correction, affected direct/identity/audit11 cases/290 assertions GREEN |
| Real I/O/faults | TCP bytes, bounded connected UDP, actual TLS rejection then child-only trusted CA, pending socket revoke, real EACCES claim refusal and spent UUID after relaunch |
| Frozen UI | 39 checks/13 primary captures, zero models; original PP10 workflows/199 checks and ordinary off UI pass; source9effe1d2 |
| Scroll/density | RED85px/scroll207→0/focus lost; GREEN71px/actual short-desktop258→258/UDP focus. Zero-to-zero observation was not accepted as scroll proof |
| Viewer | All13 primary images plus explicit regression/short-desktop selection actually reviewed with <=1.5MiB encoded budget. Native CJK46/2-glyph orphan RED →one45-glyph line GREEN, one small after crop viewed; old13 captures remain labelled9eff, notb441 |
| Packaged storage | Actual normal X3702c083 writes before →Y9effe1d2 ordinary/off writes and relaunch,6 rows/592 checks;14 explicit fixture model requests, one real TCP request, no automatic replay |
| Preservation | Nine stopped logical tables and all original content/authority retained; only exact declared protocol keys/claims alter original policy. Other authority is byte-exact |
| Source/native | Lint/six TS projects/build pass; five actual native input graphs/output hashes unchanged. No native compile or Library iOS exception used |
| Cleanup/preview | Exact six owned cache folders removed, all archives/rollback retained; installed310eb664 Preview remains healthy/untouched |

Non-HTTP audit uses null web origin, not fabricated HTTP provenance; destination
is disclosed in the original connection prompt. There is no misleading
permanent-Allow control. Three compatibility-harness sequencing/legacy-body
errors were corrected without production edits, not counted as product RED.

Private proof is `muse-direct-protocols-handoff.json`, viewer/copy/recovery
manifests, source-stamped logs and immutable before/after ZIPs. The archived
9eff package does not include the later one-string b441 Chinese correction;
entry activation/installed promotion is a separate gate.

Unrun: application-level external protocol accounts, caller-abort and4/20
pressure stress, extreme DNS/kernel/heap, ENOSPC/fsync/power loss,
native/physical/WAN/24h/downgrade and whole-product foreground95. This packet
does not complete all Muse features, arbitrary private Space data, fine task
grants, credential injection or real-provider quality.

## Muse message actions packet MR (V2 owner contract)

This packet is only double-gated Linux/web (`OPENOX_PERSONAL_AGENT=1` and
`OPENOX_MUSE_PARITY=1`). React means an emoji reaction, not a UI framework.
Original metadata, immutable Pi entries, submission receipts, files, Main/Side
lineage and composer own all state. No second message table, transcript, Agent,
model queue, permission, analytics or training consent is introduced.
The installed personal Preview and shared/native contracts are excluded.

The canonical ref is `{profileId,conversationId,source,revision,epoch}`.
`source` is the existing GS `entry:message:part` key, never a turn index.
The revision is SHA256 of the entire original displayed text. Exact fork-aware
entry membership, current visible presentation, non-temporary/non-deleted owner
and Profile/epoch are rechecked. GS and MR share the original visible-part
projection: user text or Skill argument and assistant text only; not injected
schedule/Skill prompts, thinking, tools, forms, scripts or private headers.
Grouped assistant turns get distinct per-part actions, explicitly scoped to
that visible text part; legacy copy/branch/rerun retain their original scope.
Uncommitted streaming text has no actionable canonical ref.

Optional `fields.messageActions:{version:1,revision,reactions,requests}` lives
in original version1 `ox.conversation.metadata`. Reactions are one owner choice
per exact source, including clear tombstones; no message content is copied.
The fixed allowed choices are 👍 ❤️ 😂 🎉 😮 🙏 or null to clear.
`POST /api/conversations/<id>/reactions` takes only
`{ref,emoji,expectedRevision,requestId}`. The original Profile serial/transaction
checks the source and owner-wide revision, writes value and bounded hashed
paired-owner request proof atomically, then emits original metadata-only SSE.
Repeated matching requests are historical proof (`replayed:true,inputApplied:false`),
never fresh saves; changed input/same UUID and stale peer revisions409.
`GET .../reactions/<requestId>` verifies original receipt/current target without
replaying. Source/proof reads do not mark any notice read or change recency,
fulltext, model input, permissions or attachments.

`GET /api/conversations/<id>/message-source?source&revision&profileId&epoch`
returns the revalidated limited original excerpt/role/ref and current reaction
revision; optional `window=1` reuses the bounded original GS history window.
Reply drafts retain only that ref in the existing per-chat in-memory
draft lifecycle. Selection/cancel creates no chat, file or model work. Composer
shows a bounded literal quote, cancel and source-jump; jump waits for the real
original render/window, preserves the current draft/attachments/background,
and offers a return to the composer. Per-chat switches retain only their own
ref; editing explicitly cancels conflicting unsent Reply, never attachments.
Reset/unpair/owner change clears all old refs and retires late results.

Actual Reply send uses original `POST .../messages` plus UUID `requestId` and
`reply:<ref>`; no client-supplied quote/text/path/purpose fields are accepted.
Inside original Pi admission transaction, the Host validates the source CAS
and constructs a separate literal user-content text part, labelled quoted data,
not a system/developer instruction. The first user text part remains the actual
new request and original attachment markers. Optional original input-entry data
stores only version/paired-owner/request proof and minimal reply ref; the quote
exists only in the explicitly sent original user input, not metadata/another DB.
The original visible input/GS projection omits quote framing/internal noise.
Original submission receipt is the authority for accepted/placed/done/unanswered,
not latest assistant output. Admission and proof share its transaction; original
Approvals task lease surrounds dispatch and lasts to settlement.
`GET .../submissions/<requestId>` is read-only owner proof. Matching replay is
historical, changed input409, and unknown transport never auto-resubmits.
Unconfirmed Reply leaves draft/attachments/ref intact until explicit proof or
owner confirmation; failures/late route changes cannot clear a different draft.
At most32 unresolved `{id,requestId,epoch}` records in origin/Host/Profile/
paired-device-scoped sessionStorage restore read-only proof after reload, not
drafts, attachment paths, source refs, quote text or automatic submission.
Historical quoted inputs inherited by branch keep their original source identity;
rerun preserves their already-sent literal context without adopting a new source.
Fork/regeneration remove copied reaction metadata/request proofs and Main remains
owned by its existing transfer rule, not by a message ref.

Bounds: at most1000 reaction target/tombstone records and5000 requests per
conversation, 2MiB encoded action metadata, at most1000 canonical action refs/
512KiB per original rendered window with explicit `limited` coverage,
4KiB reaction input, 512KiB message
input, 1MiB encoded source entry, source key80 bytes, 4000-scalar/16KiB quote,
160-scalar composer excerpt, 10 original attachment paths and100000-character
new request. No silent pruning/empty replacement; corrupt/future/unavailable
metadata503, capacity507, oversized input/source413, malformed400, owner401/403,
missing/foreign404 and stale409. Original Pi deserializes a record before the
encoded bound; this is not an extreme-record heap/power/ENOSPC certification.
All new routes are private same-origin/no-store and original content-admission/
epoch fenced; neither gate permits the new routes/behavior alone.

| ID | Setup → action | Required result |
| --- | --- | --- |
| MR-01 | Original canonical user/multipart assistant, paired clients → choose/toggle/clear/reload/SSE | Exact per-part persistent owner value, unchanged text/recency/Search/notices/model dispatch |
| MR-02 | Temporary/hidden/deleted/private/foreign refs, peer CAS, same UUID, fork/rerun/Reset, bad/full/I/O/unknown transport | Explicit rejection/current or historical proof, no copied/adopted reaction, no replay/false save |
| MR-03 | Existing Main/Side/Space/discuss draft and attachment → select/cancel/jump/back/send | Correct quoted composer, no pre-send creation/model; actual original single admission/model fixture gets real quote/new request/files |
| MR-04 | Source edit/delete/Reset, stale source/ref, forged quote, failed/unknown send, late close/tab/SSE/Settings | Fresh source confirmation, retained unconfirmed draft/files/ref, exact receipt check, no automatic duplicate or foreign content |
| MR-05 | Keyboard/hover/touch/More, actual predecessor normal package → Y ordinary writes/relaunch, EN dark/light/ZH/compact/off | Actual copy/read/share/edit/branch/rerun retained, truthful cancel/failure, all old owners/authority preserved and screenshots individually viewed |

Use the maintained workspace/services protocol targets and existing private
paired headed `muse-workspace-ui.ts` gym harness; no fourth suite or unit lane.
Actual X-written immutable normal package is required for storage evidence.
UI01/UI23 show React/Reply/More controls only; private text and uncaptured picker/
quote/deep-menu states are reference-blocked. No formal V95 or whole-product
acceptance follows from source/protocol/Chromium success.

MR protocol RED on main68194303 executes all nine maintained cases with36
assertions: original source has zero canonical action targets where three are
required, so React/Reply are missing. Fixtures/Host/runner execute normally;
production has not changed. The actual clean928b6dc5 normal predecessor ZIP was
frozen before edits, SHA256
`6eed8acc797b9fbc8dfcd4e9c1633d374d7fba7abbad4dc639ff3085085bd9f4`.
Real paired headed UI RED on clean7d391231 shows original Copy/Share/Branch/
Regenerate but zero React controls, with the original unsent draft intact.
One explicit isolated fixture turn supplied the source; no page errors.
The actual reviewed image/result is private
`muse-message-actions-ui/red-1794694450337-f59ed27c`; no UI production changed.
Initial original-owner protocol implementation passes the same nine MR cases/
176 assertions and the bounded33-case/1338-assertion GS/Main/lineage/files/
Space/discovery/notice/DC/SS/CN/PP dependency packet. Repository lint/six TS
projects and portable build pass. Five actual native input-graph hashes and
output bytes remain exact. This is a protocol checkpoint, not rendered Reply/
More, packaged compatibility or final MR acceptance.
The first real headed controller packet passes nine workflows/61 checks with25
settled captures: exact React/peer/CAS/lost and stale receipts, quoted composer/
original model input/files, original More edit/branch/rerun,625-entry GS source
window, Space/discuss and real Reset epoch. It is labelled working-tree evidence.
Three representative quote/More/compact captures were individually viewed;
the post-proof transport toast needs a focused renderer follow-up before final
acceptance. Required medium36/1378, lint/six TS projects/build and all five
native graphs pass. Normal package and full frozen viewer acceptance are pending.
Focused real headed RED on clean457e3292 confirms an actual UX contradiction:
after a lost response and verified original send receipt, the preserved inline
unknown state clears correctly and no send repeats, but a sticky “Failed to
fetch” toast remains beside “original send is recorded.” Three explicit fixture
turns, no page errors; private
`muse-message-actions-ui/red-1794696244990-9d72a93a/feedback-result.json`.
On clean2bedc503, a real Host409 for a browser request with an explicitly stale
source revision rejects before any model, but the composer still enables Send
and original `live.error` incorrectly paints an assistant run failure despite
no admitted input. The headed `--source-red` case and maintained MR-04
`view.error === null` assertion both execute RED before their correction.
Frozen9fbb4d45 real screenshots reveal an unstyled result-check control: actual
text `rgb(150,152,155)` on native `rgb(107,107,107)` is only1.84:1 contrast.
The headed `--contrast-red` check executes and fails4.5:1 before CSS changes;
one explicit source fixture turn and no page errors. Private evidence:
`muse-message-actions-ui/red-1794697066269-2ba25d45/contrast-result.json`.
Focused same-tab reload RED on clean2cf0ff18 proves identity-only recovery does
not restore quote/text/files, yet its current wording falsely says they “are
kept.” The original send/receipt exists, two explicit fixture turns and no
automatic replay/page errors; existing headed `--reply-followup --restore-red`
fails the intended truthful-restoration assertion before its wording correction.
Late bounded MR-05 review finds a real legacy-retention gap: on cleanbec4c489,
an actual original temporary assistant has no new persistent ref (correct), but
also loses its pre-existing Copy/Read/Share actions (incorrect). The existing
headed `--legacy-followup --legacy-red` executes and fails missing More before
its correction; two explicit fixture turns, no page errors or new permissions.

Bounded MR-01–05 Linux/web source acceptance is GREEN on3702c083. All executed
RED/GREEN checkpoints are reachable on main with the required session trailers.
The maintained MR packet passes13 cases/231 assertions; the necessary medium
packet passes37/1393, including GS, Main/Side/branch/rerun, files/Skill, Space,
notice, DC epoch/Reset, SS, CN and PP. Those protocol-owner bytes are identical
at final source; later changes are web feedback/contrast/legacy More only.
There is no second message DB, Agent, model queue or native/Pi contract fork.

Final clean paired headed Chromium passes9 primary workflows/65 checks,
3 focused reload/context workflows/19 checks and1 temporary legacy More
workflow/5 checks; ordinary off mode passes3. These use17 explicitly sent
isolated fixture turns in total, never real providers. React/selection/cancel/
source/proof reads dispatch no model. Focused Space/discuss checks inspect the
actual new quoted provider input and fully rendered last reply, not an earlier
matching substring. Thirty-three MR/off captures and four GS dependency captures
were individually viewed. The existing GS headed packet also passes9/149 with
zero model calls and genuine >4k message/file/context anchors.

Actual owner/peer CAS, canonical JSON-order-independent request proof, stale/
foreign/private/temporary/deleted refs, lost committed responses, historical
receipts, same-tab identity-only reload/new-draft isolation,625-entry source
navigation, preserved draft/uploads and real Reset epoch are covered.
Actual SQLite writer-lock refusal, corrupt/future/full1000-target metadata,
1001-ref limited projection and4000/160-scalar source/excerpt bounds fail closed.
More keeps original Copy, conditional Read/Share, Edit/Branch/Regenerate and
correct temporary eligibility. Controlled clipboard/share refusal/cancellation
is explicit; the successful clipboard write is real, with no OS clipboard read.
The low-contrast native-gray result control was corrected from1.84:1 to15.86:1;
unadmitted source refusals no longer paint fake model failures or leave Send ready.

Actual immutable normal928b6dc5 X writes original populated chat/file/lineage
state → normal3702c083 Y reads/reacts/replies and performs ordinary branch/rerun/
file/off-mode writes → Y relaunch:504 checks/five rows. All nine stopped encoded
SQL tables are exact across readonly startup/source/Search, immutable entry rows
are unchanged by React, and all old physical content and encoded original
auth/Secrets/connector/policy/device/attachment owners are preserved. Only
operational logs change in the readonly tree. Six model calls are the explicitly
requested ordinary/quoted/rerun writes; reads/reaction/relaunch replay none.
Normal packaged source helpers and web compilation, repository lint/six TS
projects and portable build pass. Five actual native input-graph hashes and
bundle bytes remain exact; no native build or missing-iOS-config waiver is used.

UI01/UI23 private message foreground is redacted; picker/quoted-composer/deep
More/light/ZH/compact reference states are unavailable. Formal V95 remains0.
No Safari/native/physical, real provider/model quality, actual share/audio
delivery, full5000-receipt/2MiB stress, extreme-record heap/resource load,
ENOSPC/fsync/power-loss or downgrade acceptance is claimed. Exact source/proof/
artifact hashes and owned cleanup are in private `muse-message-actions-handoff.json`.
All immutable predecessors/reviewed proof/rollback are retained. The protected
310eb664 Preview/PID45320 is untouched. Stop here; remaining Muse scope belongs
to the parent, not this packet.

## Muse global Search packet GS (V2 owner contract)

Only double-gated Linux/web private paired-owner Search is in scope. React/Reply,
model tools, native contracts and the installed Preview are unchanged. Search
reads the original Pi conversation/presentation/metadata/entry and file owners;
it never prepares a transcript, reconciles files, creates Main, marks notices
read, writes an index or invokes a model. Operational device presence is separate.

`GET /api/search?q&scope&limit&requestId&cursor` uses a UUID request identity,
`scope=all|chats|files` (default all), limit1–50 (default20), and an opaque,
single-use continuation. Unknown/duplicate parameters are400. Queries trim and
NFC-normalize, at most200 Unicode scalars/800 UTF8 bytes, with deterministic
locale-independent upper/lower case folding, not regex or token/semantic search.
Grapheme mapping returns original UTF16 snippet/range offsets, including expansion
and combining characters. Empty query means actual original-owner recent activity,
not search history; favorites do not override recency.

Visible non-temporary conversations alone participate. Inherited visible messages
are keyed by original entry/message/part and deduplicated onto the first current
visible owner in activity/id order. The snapshot is original committed entries;
drafts/live uncommitted partials are not indexed. Only displayed user text (Skill argument,
not injected instructions; scheduled hidden prompt excluded) and assistant text
parts qualify. Thinking, tool output/arguments, forms and private docs do not.
Files use original public IDs/aliases, excluding hidden/deleted/retired owner
files and app/state/VM/log/cookie/repository/mount/internal conversation records.
UTF8 fatal decoding and binary detection are mandatory; HTML is literal source,
not execution, extraction, PDF or OCR. Names remain searchable without content
permission. Unregistered physical files are reported, never adopted by Search.

Each page rechecks the complete bounded logical/physical metadata inventory
and content epoch before publication; any change invalidates continuation.
At most5,000 conversation records/10,000 public file objects/4MiB metadata;
4 simultaneous120-second queries and512 owner-scoped120-second cancellation
identities (including cancel-before-GET);1MiB source/8MiB or128 entry scans per request/
64MiB per query;2,000 retained result references per query/4,000 per Host;
64KiB result pages and2MiB target replies. Limits, unsupported encoding,
unprepared native sources and unreadable content are counted explicit coverage
issues. Budget continuation may contain zero matches; only an exhausted inventory
with no skipped scope is complete. Terminal limits never claim no results.
No full-store content copy is retained between keystrokes or pages.
Physical file sizes are admitted before reads. The original Pi API deserializes
one immutable record before its encoded1MiB rejection/accounting; this is not a
hard heap limit for an arbitrarily large historical record. Extreme-record
memory/scale and wall-clock expiry stress are not certified by the bounded packet.

`DELETE /api/search/<requestId>` cancels only that owner's transient request.
`GET /api/search/targets/<opaqueRef>` revalidates original identity, source
revision, visibility and epoch, returning a bounded genuine chat window or
original file text/range. Verified binary downloads use the same opaque owner
reference, never a client-forged path. Retained moved-file aliases resolve only
unchanged original bytes; deletion/recreation never binds an old reference.
Changed sources409, expired/foreign refs404, invalid input400, origin403,
unavailable503, inventory/retained-limit507. All replies are no-store; same-origin
admission includes GET, and Search is not an iframe/RPC/model capability.

The existing app controller owns navigation. Exact targets render before
scroll/focus/highlight; an anchored history window must not be overwritten by
the normal600-entry refresh or scroll-to-bottom callback. Original draft,
attachment and stable background workbench ownership remains. Debounce,
abort/request retirement/latest generation, route/close/Reset fences, accessible
keyboard/clear/continue/retry/loading/empty/partial states are required.

| ID | Setup → action | Required result |
| --- | --- | --- |
| GS-01 | Main/Side/lineage, >4k visible text, English/ZH/combining Unicode, public text/HTML/binary/private sentinels → query/recents | Actual original matches/snippets, correct visibility, no model/read/write or secret/internal output |
| GS-02 | >500 conversations and >600 history entries → continue; peer edit/hide/move/delete/recreate/Reset/open | No duplicate/omitted matches within declared budgets; inventory/cursor/epoch/ref fences and exact original anchors |
| GS-03 | Invalid queries/filter/cursor, denied reads, invalid UTF8, oversized source/inventory, cancellation/transport failure | Explicit recoverable error or counted partial/unsupported scope; never empty/complete fallback or source mutation |
| GS-04 | Normal paired no-model UI, drafts/attachments/create-Space/discuss background → keyboard/query/clear/retry/close/late/open | Actual title/target render and exact highlight, preserved controller/frame/drafts, no notice read from Search |
| GS-05 | Actual packaged41ed5f22 predecessor → normal Y/search/ordinary writes → second Y; UI24 dark and light/ZH/compact/off | Stopped encoded-record and authority preservation, immutable ZIPs, real viewer review; no unsupported V95 claim |

Use the maintained workspace/services protocol targets, existing private
`muse-workspace-ui.ts` gym harness and predecessor compatibility lane only.
Native/physical/real-model, PDF/OCR, shared-resource load, power-loss and downgrade
remain separate unrun gates. Record actual outcomes after verification.

GS rendered RED ran on clean main0dcf6c15 through normal pairing with no provider:
an ordinary original public file contained `GSfilebody`, but Search returned
zero results and “No matching chats”; the unsent draft survived and model calls
were zero. Private `muse-global-search-ui/red-1794690171558-8e066db2` retains
the actual capture/result. Existing harness SHA256
`7e6db0ac9d571420dab19abed0ba85ee99485c885edcaa64fd91bc482a541048`.
The normal clean41ed5f22 predecessor package is frozen separately, not installed.

GS-04 exact-range rendered RED ran on clean59ab50d2 with625 original history
entries and a >4k message: the right title/source/`GSUIancient` highlight rendered,
but its actual range was y2075–2093 outside the y98–656 scroller (scrollTop0).
Zero model calls/page errors. Private
`muse-global-search-ui/red-1794691037387-693b52da` retains the image/range proof;
harness SHA256`f80e20f02bcdfc2f4b8c704bbd50849ef7021665ac39a3aa4c3a21c1f7facf98`.

The normal Mac personal-package build on clean07fab79d reproduced a packaging
RED: the newly shared Linux Search contract was outside the packager's existing
`src/` and `web/` runtime roots, so the packaged browser build could not resolve
`../search-contract`. This is a real missing runtime input, not a dependency or
fixture failure; private `muse-global-search-package-red.log` retains it.

GS-04 file-summary RED on cleand2eff995 found the correct original file but
rendered only its name/path, hiding the actual matched body snippet. The real
paired no-model card/capture is retained at
`muse-global-search-ui/red-1794691759329-92c11fb5`; no page errors or dispatch.

Bounded GS-01–05 Linux/web source acceptance is GREEN on6074de1e. Ten maintained
workspace cases/681 assertions cover original fulltext/visible lineage,505
conversations,625-entry anchors, literal EN/ZH/NFC/casefold, private sentinels,
changed inventories, retained move aliases, deletion/recreation, read failures,
cancel-before-GET, oversized indivisible Unicode snippets, actual10MB file
admission/continuation and the2000-of2002 retained-reference partial limit.
The necessary original Main/Space/Library/notice/DC/SS/CN/PP packet passes27
cases/1346 assertions, including those ten GS cases, not a full-product retest.

Actual normal paired no-model headed UI passes nine workflows/149 explicit
checks;20 source-stamped settled captures and the ordinary off-mode capture
were individually viewed. It proves real beyond4k/earlier-page content and
rendered range visibility, original file text/snippets, Chinese/Unicode, load
more, keyboard/clear/Escape/backdrop focus, loading/actual I/O/retry/empty/
unsupported, real paired peer conflict, late query/close/Settings/Reset epoch,
and preserved Main draft/attachment and stable create-Space/discuss backgrounds.
Private final evidence is
`muse-global-search-ui/green-1794693361303-509893ae`; finite viewer transitions
are settled before capture. The earlier faded file-sheet capture was a capture
timing issue and is superseded, not a renderer production defect.

Actual normal clean41ed5f22 and6074de1e packages pass419 compatibility checks:
X-written original chat/lineage/Main/files/Space/Goal/Feed/identity plus retained
notices/credentials/policy/device authority → normal Y/Search/ordinary message
and file writes → second Y. All nine stopped encoded SQL tables and original
authority bytes are exact across readonly Search/relaunch, all old physical
content remains, and only operational logs change in the readonly tree.
Immutable packages and before/after ZIPs are retained privately at
`muse-global-search-compat/6074de1e-8dc772a7`.

Repository lint/all six TS projects and portable build pass. Five actual native
input graphs reproduce byte-identical native bundles; no native source/config
input changed, no native build or old iOS configuration waiver is claimed.
The UI24 public overlay geometry is500×350 CSS at the reference viewport/DPR;
redacted content and unavailable light/ZH/compact/query/error references cannot
score V95. Formal V95 remains0. Native/physical/real-model, PDF/OCR, downgrade,
shared-resource load, power/ENOSPC and extreme historical-record memory remain
unrun. Protected Preview is untouched; React/Reply and all other Muse scope are
not started here. Clean source/proof/cleanup identity is in the compact private
`muse-global-search-handoff.json`.

The explicit beyond4k original-file viewport case subsequently reproduces RED
on the unchanged8b981364 production bytes (only acceptance/storage docs dirty):
the right original text/range resolves, but y1552–1567 lies outside its actual
y0–736 `.file-document` scroller, whose scrollTop stays0. This supersedes broad
long-file-anchor acceptance until GREEN. Real paired no-model evidence is
`muse-global-search-ui/red-1794692891211-330d9680/file-anchor-result.json`.

The range correction96e0e377 passes the real long-file case, but actual settled
viewer review then reproduces a coupled header-overlap RED: its scroll viewport
starts y0 behind the filename/close/download header ending y52. Exact proof is
`muse-global-search-ui/red-1794693232670-9dfcd375/file-header-result.json`;
no missing-glyph/renderer claim or native input change is inferred.

Both real long-file defects are GREEN on6074de1e: the original range is visible
inside its actual document scroller, whose viewport starts below the readable
filename/close/download header. The complete final clean-source headed packet
passes9/149, with20 settled original images plus off-mode individually viewed.
Actual packaged upgrade/relaunch419 and final lint/build/native-hash proof also
use6074de1e. Only owned QA processes/caches and145 unselected captures were
removed; every reviewed image, RED proof and immutable package/snapshot/backup
was retained. The protected Preview PID45320 is still running and was not read,
searched, promoted or reconfigured. No React/Reply scope was started.

## Muse Permissions packet PP / permission CP-05

The exact pre-production policy/default/CAS/scope/dispatcher/bounds contract is
V2 in business `plans/personal-agent/muse-connectors-permissions-slice.md`.
Only double-gated Linux/web behavior is changed. Original format2 rules,
original approval history and actual task/file/schedule identities remain owners.

| ID | Setup → action | Required observable outcome |
| --- | --- | --- |
| PP-01 | Two paired owners, API read/write, original technical overrides → defaults/action/source edits, replay/proof and peer CAS | Some is not global Allow; inherited/custom truth matches original dispatch, changed input cannot replay success, original writers preserve optional metadata |
| PP-02 | Browser/navigation/script/PDF/HTTP/API/MCP/Space/schedule original paths → Allow/Ask/Deny/revoke/reset | Denied new work has zero dispatcher/file/network/model mutation; scripts cannot bypass upload/download; stale Space binding refuses; schedule Deny precedes model creation |
| PP-03 | Original submission once/task/Always/site, pending answer, audit/policy corrupt/future/full/I/O/external writes → finish/cancel/revoke/read recovery | No conversation-wide task grants, late answer cannot override revoke, no unaudited Allow or empty replacement; Reset retains history/secrets/content/connections |
| PP-04 | Historical original sandbox inventory → eight unavailable categories | Superseded by current DP-01–05 finite checked transport controls above; no inert enabling flag was used |
| Permission CP-05 | Actual paired Settings → two defaults/five objects/Browser read-write-background/dropdowns/reset-confirm/cancel/error/retry/unknown/proof/peer; dark/light/ZH/compact/dependent pages; actual packaged X→Y→Y | Stable real viewer captures, original policy/dispatch evidence and retained stopped authority/secret/content owners; no formal V95 without frozen per-state foreground comparisons |

Use the maintained Host services/workspace/browser/web protocol runner, extend
the existing private `muse-workspace-ui.ts --permissions`, and the actual
normal-packaged clean08165cc3 predecessor. No fourth UI/unit suite.
Protocol RED `2a8e98ea` is reachable on main; initial original-owner GREEN
`fb09efa2` passes9 cases/174 assertions. Public HTTP boundary reproducer
`95de626a` and same-target GREEN `979d6c63` add the real anonymous-fetch path.
Permission CP-05 actual paired no-model UI RED on `979d6c63` found all four
consumer root controls absent: technical All Actions/functions list remains.
Rendered UI, storage and broader dependencies are not yet accepted at this checkpoint.

Boundary recovery RED on `d12b9293` additionally covers a specific website Allow
under a restrictive global capability Deny (projection must show effective Deny),
and real private-directory write failure followed by unconfirmed owner proof.
The latter must offer explicit inspection/fresh intent, never a replay or an
unrecoverable browser-local pending flag. Actual paired candidate reaches the
missing inspection control after rollback; a prior source-clean precondition
failure is not counted as RED.

Bounded PP runtime acceptance is clean main `8c0064b6`. Original-owner RED
checkpoints through `c423b76d`/`2be54504` are reachable on this task's main:
the same six final targets pass6/78; all23 PP cases plus original policy
compatibility pass24/416. The affected original-owner dependency packet passes
81 cases/2,911 assertions; the original advanced service case independently
passes1/71. The earlier combined cookie-counter fixture failure is not
relabelled as a merged pass. Lint, six TypeScript projects and ordinary build
pass; five actual native input graphs/output hashes remain unchanged, not a
native compile waiver or native acceptance.

The actual paired UI passes10 workflows/197 checks/52 captures, plus12
late-close/tab/owner-proof checks/5 captures and the ordinary off-mode case.
Forty-five current-source selected images (39 main,5 late,1 off), two actual
earlier RED images and eight reference hashes are retained privately.
The initial full-frame review incorrectly reported disappearing late-close
icons. A bounded CP-05 renderer follow-up at clean `ac20ceee` decoded the
unchanged original PNG and compared four actual headed Chromium states:
fresh document, late reply, real close/reopen in the same document, fresh peer.
All13 original icons have actual stroke pixels in all5 rasters; native-pixel
crops were directly viewed. No production/style/DOM defect or headless capture
loss reproduced, so no fabricated rendered RED, production fix, repaint hack,
sleep or mask was applied. Original images/source remain intact; exact SVG
boxes/raster counts and the headed reproduction command are in the handoff.
This corrects the earlier review interpretation, not a visual95 certification.
Formal foreground V95 remains0.
Light/ZH/compact/unknown/error reference states and external/native capabilities
are reference/resource blocked, not imagined matches.

Actual frozen clean08165cc3 normal package → original X writes → ordinary
Y PP-only writes/real denied and approved one-shot calls/off writer → Y second
normal launch passes402 checks: all9 stopped logical tables,4 full device
authority records, all old content/audit, and exact original Secret/connection/
attachment bytes are retained. Immutable before/after ZIPs and exact commands
are in session `files/muse-permissions-handoff.json`.
The historical PP-04 unavailable projection is superseded by current DP above.
Arbitrary private Space owner reads, safe credential injection, persistent
Browser scripts/popups/background sockets/unrestricted sync and fine per-task
trigger/tool allowlists remain unavailable. This is not all-Muse completion.

## Muse Connectors packet CN / connector CP-05

These scoped Muse IDs are distinct from the existing Host connectivity CN packet.
The production-before-RED contract is frozen in business
`plans/personal-agent/muse-connectors-permissions-slice.md`. Both gates are required;
ordinary/native/default-off semantics and the installed preview are retained.

| ID | Setup → action | Required original-owner result |
| --- | --- | --- |
| Muse CN-01 | Real bounded selected/conflicting/invalid/native Catalog, saved/attached/configured → directory/search/Available/Connected/category/Featured/See all/details | Complete or explicitly incomplete inventory; verifiable semantic categories; no auto login/model; configured is not authenticated |
| Muse CN-02 | Original API read channel, Browser sessions, no-auth MCP and OpenOx DCR server → configure/connect/verify/choose/cancel/disconnect | Original typed credentials/bindings and exact service identity; actual access proof; owner-scoped flow; dependencies/confirmation; zero new disconnected dispatch |
| Muse CN-03 | Bad issuer/resource/state/redirect, refusal/token/store/refresh/revoke faults, peer/cancel/reload/Reset/relaunch | No replay or cross-owner/cross-consumer write; explicit failed/unknown/unsupported; original audit before dispatch; live-file proof, bounds and epoch fences |
| Connector CP-05 | Actual paired no-model UI, dark/light/EN/ZH/compact/off, dependent Settings/DC/SS/Agent/chat, actual clean X → Y ordinary writes → Y relaunch | Stable selected viewer captures, honest reference/V95 limits, preserved stopped authority/secret/attachment/policy/content owners and immutable snapshots |

Use existing `linux-host-services.test.ts` and the relevant workspace dependency
packet, existing isolated `muse-workspace-ui.ts --connectors`, and actual packaged
predecessor storage matrix. No fourth UI/unit suite. Missing external OpenOx
registrations/accounts, unimplemented brand connectors, native/physical/provider
quality and unobserved foreground reference states are blocked, not inferred passes.

Connector CP-05 rendered RED was executed on clean main `ab1679eb`: the normal
paired no-model Settings showed the old technical list, with all eight frozen
directory/Search/tabs/Featured/four-category controls absent. Existing session
harness SHA256 `2bb3f1664d0f1ca0349ce447f5d94dd0387d5d6dea7ed883e2e7379d947bd190`;
private `muse-connectors-ui/red-1794672193004-d7a71870` includes the actual
foreground capture/read result. No model/provider or installed preview was used.
Real cross-site OAuth RED was then observed on clean `d49afe2d` using only
owned `localhost`→`127.0.0.1` origins: the original paired cookie remained
SameSite=Strict and was correctly omitted from the initial callback, leaving
zero token exchanges. Same-site loopback success is not cross-site evidence;
the callback must stage only transient code and require the original paired
owner's same-origin completion without weakening ordinary cookie policy.

Bounded original-owner CN source acceptance is now verified at clean runtime
`077f1acb`:15 protocol cases/435 assertions; required shared-owner packet48/
2282 GREEN; original advanced service share/import/delete case71 assertions
GREEN in its isolated fixture. A49-case combined attempt hit the pre-existing
absolute cookie-counter expectation (2/3 instead of1/2); it is recorded, not
claimed passing or treated as a product change.

Actual normal paired no-model browser runs pass12 workflows/142 checks/46
captures, plus the real cross-site Strict-cookie return (one exchange, no
cookie weakening). All47 primary/cross-site and16 selected dependent
Settings/DC/SS/off/Main/Agent captures were individually viewed. Public
Search/segment geometry is within1 CSS px; foreground V95 remains0 because
deep/light/ZH/compact reference and live brand/provider gates are unavailable.

Actual clean normal-packaged f8c9b5e writes the predecessor Catalog/API/MCP/
Secrets/bindings/attachments/Goals/discovery/identity/history/MEMORY fixture.
Changed normal startup, ordinary connect/disconnect/settings/off writes,
real private I/O refusal and second launch pass423 checks, preserve9 complete
stopped logical tables and4 stopped authorization records, and lose no old
file (27→31). Immutable before/after/package and private viewer/source/
cleanup proofs are in session files. Four controlled model calls are only
legacy original source authoring; connector configuration uses no model.

Existing lint/six type projects/portable build and all five unchanged native
input-graph/output-hash proofs pass. No installed preview promotion, native
configuration waiver, external account authorization, new credential/runtime
owner, PP/direct-network implementation or whole-Muse acceptance is claimed.

## Muse Data controls packet DC

The frozen DCV2 contract is in business `plans/personal-agent/muse-data-controls-slice.md`.
Only Linux/web is in scope. Collector/training is unavailable and no consent
mutation exists. Preserve original Secrets v1, Host/Profile identity, settings,
connections/permissions, authorization, Browser state and all immutable backups.
All content operations use paired authority, both gates and no-store responses.

| ID | Setup → action | Required owner/rendered result |
| --- | --- | --- |
| DC-01 | No model/collector, unpaired/foreign/single/off gates → read explanation | Truthful not-sending state, provider policy independent, no mutation/dispatch |
| DC-02 | UTF8 text/MD, OpenOx ZIP, supported ChatGPT text mapping → upload/preview/cancel/select/edit/review/approve | Passive user text, atomic original manual candidates, original MEMORY CAS/reconcile, no SOUL/permission/suggestions changes |
| DC-03 | Empty/unsafe/CRC/encrypted/bomb/unknown/oversized input; peer edit, held/lost response and actual owner I/O refusal | Before-mutation rejection, source-linked explicit decision, original receipt read verification, no overwrite/replay/false whole-batch success |
| DC-04 | Actual populated original/older owners including hidden lineage/files/media/all private content → export/download/parse | Complete SQLite/physical/VM content plus versions/scope/hashes; no automatic secret/token/cookie/authority export; changed/busy/unsafe/badstate/oversized refuses |
| DC-05 | Small authorized all-owner fixture, two clients → actual summary/cancel/stale/busy/confirmed Reset; I/O failure/restart | Durable confirmed phase before deletion, exact inventory erasure, old tasks/context cannot resurrect, original kept bytes/identity preserved, incomplete never success |
| DC-06 | Original paired browser UI15 dark EN; light/ZH/compact/off/dependencies; actual X writer→Y ordinary writes→Reset→second launch | Stable foreground captures and viewer review, real late/SSE/tab/abort/proof handling, true stored-owner compatibility; formal foreground V95 remains0 unless actually measured |
| DC-07 | A Space page its device left open on the Host (a tab closed or reloaded, or the device away when it went: no close came) → summary/confirmed Reset | Reset completes without a restart and holds nothing (no pending recovery; ordinary reads answer); the page is dropped without running conversation hooks on closed content, and its session is refused (410) in the new workspace |

Maintained protocol owner is `linux-host-workspace.test.ts`; rendered exploration
reuses session `muse-workspace-ui.ts --data-controls`, not a fourth suite.
Bounds: import ZIP8MiB/expanded16MiB/entry8MiB/128 entries; text512KiB;
preview2,000 sources/512KiB total/32KiB source;1–20 facts/1,000 characters each;
two10-minute stages. Export128MiB/32MiB/256 entries. Reset10,000 authorized
objects/128MiB/32MiB, two2-minute confirmations,4MiB journal/500 receipts.
Reference sublayers without originals are reference-blocked, not V95.
The intended protocol RED is reachable `0da78e42`: six compiled/executed
cases fail on absent Data controls HTTP404,12 assertions (actual RED LOC304/-1).
The same six-case protocol target now passes243 assertions, including genuine
unconfirmed journal-write EACCES and confirmed deletion EACCES followed by normal
startup recovery. Lint/six TypeScript projects/portable build pass. The original
five native bundle audits retain their input counts and byte sizes; native
compilation is not claimed. Rendered/storage acceptance is not yet recorded.
The additional reachable stage-lifecycle RED `a4678882` executes the actual Host
ignoring a supplied upload identity. Its matching GREEN passes1 case/13 assertions:
known stage cleanup, cancel-before-arrival and cancel-while-reading, without
active content mutation or model calls.
First original paired rendered GREEN covers9 workflows/134 explicit checks and
24 stable captures: no-model content explanation, text/OpenOx/ChatGPT preview,
select/edit/cancel, original manual review/publication, real peer MEMORY CAS,
lost publication/read proof, late upload/close, unconfirmed import/Reset,
actual private ZIP download/hash parsing, stale Reset and genuine confirmed
deletion EACCES followed by ordinary startup recovery; light/ZH/compact and
original Passwords preservation. Viewer-discovered separator/color, file-name
and verification visibility defects were corrected. UI15 public card rectangles
are within1 CSS px with no masks; formal foreground V95 remains0.
The reachable incomplete-result RED `24dbf027` now passes the same owner case
with42 assertions: pending counts are confirmed scope plus recorded-object
progress, not completed deletion. Full clean-source/dependency/storage packet
acceptance follows; these initial source checks do not certify native, physical,
real-provider, power-loss or installed-artifact promotion.
The reachable complete-inventory/preparation RED `e96b330e` demonstrates an
accepted stale private title and a genuine staging EACCES interrupted preparation
with an unexpected original Goal written while that QA Host was stopped.
The matching owner packet now passes4 cases/137 assertions: full closed logical
SQLite fingerprint rejects changed private metadata/hidden visibility; each
original content owner proves empty before startup publishes recovery. This is
not a second runtime, manual SQL delete or native/power-loss certification.
The later-phase VM RED `8fb95133` executes actual confirmed deletion EACCES and
an independently written original paused schedule while that Host is stopped.
All10 DC protocol cases now pass324 assertions. Recovery revalidates original
VM content in every phase, syncs reset-specific owner/baseline writes before
advancement and guards database sizes before projection. Lint/six TypeScript
projects/portable build pass; native input counts/sizes remain unchanged.
DC-06 current-file dependent RED is executed in the original paired harness:
after actual confirmed Reset and recovery, an ordinary current-epoch HTML file
opens through `/#/file/...`, but its original frame service call receives409
because the existing streamed canvas writer omits the content epoch. This is
an actual admitted file/rendered request, not a mocked busy/HTTP response or
onboarding/route setup failure. Fix must bind the frame's original epoch,
not remove stale-authority protection or silently authorize old frames.
The matching paired packet now passes11 workflows/158 checks/28 captures,
including the actual post-Reset original HTML service call, a32MiB+1-byte owned
oversize refusal, one explicitly held original loopback model/busy refusal and
a successful second Reset whose held response is read-verified after real SSE
reload without resubmission. Only that bounded busy fixture makes one model
call; memory import/review/export/reset/collector make none. The original frame
captures its content epoch for call/answer/close, distinct from its local
document generation; stale frames are not granted a new epoch.
DC-01–06 bounded source acceptance is now recorded at tested clean runtime
`ab471858`:10 owning protocol cases/324 assertions;36-case original prerequisite
selection/1,949 assertions; final paired11 workflows/163 checks/29 captured states
(20 selected stable foreground captures individually viewed), plus4 original
Settings/off/Agent/Main-Side dependency modes (8 selected captures viewed; Agent
has its own132 explicit checks, no reused SS counts). Actual clean packaged
0da78e42 X writes→Y normal complete SQLite-table/owner preservation→ordinary
import/publish/file/full ZIP parsing→explicit Reset→real confirmed EACCES/exact
owned SIGKILL→Y second-launch recovery/new writes→stable subsequent launch
passes292 checks. Immutable before/after snapshots stay private.
All five native bundle contributing inputs/output hashes equal stable8c;
native compilation and the old Library/Space iOS exception were not used.
UI15 public geometry is0 except actions/Reset y=-1 CSS px, masks=[]; formal
foreground V95=0. No OpenOx collector/training mutation/model extraction exists.
ENOSPC/fsync fault/power-loss/native/physical/real-provider/downgrade/resource
work remains explicitly unrun. Only task-owned QA caches/hosts/browsers and
unselected captures are cleaned; the separate installed310eb664 Preview and
all old backups/rollback artifacts stay untouched. The parent Muse program
continues; this checkpoint does not promote an installed artifact or close
Connectors/Permissions/full Search/Space/voice/integrations.

## Remote access Host packet RA (decision 0084; gates `OPENOX_REMOTE_ACCESS` and `OPENOX_REMOTE_ACCESS_SCREEN`, default off)

The Host side of managed remote access: a relay channel that serves requests arriving through a tunnel and treats none of them as local. The IDs are those of the business repository's remote-access test plan; only the Host cases that need no service, no AWS and no domain are here. Each runs an isolated Host, a self-made certificate trusted by the test client alone (never by the machine), and a fixture "tunnel" that connects to the channel's Unix socket and sends a PROXY v2 header, then speaks TLS. The loopback listener is checked in the same cases so that nothing changes for the home network. With the gate off nothing listens, every `/api/remote-access` call is 404, and no page changes (RA-64).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RA-44 | The real `serve` command with the gate on, and a name and a certificate given by hand (`OPENOX_RELAY_HOSTNAME`, `OPENOX_RELAY_CERT`, `OPENOX_RELAY_KEY`); then with the gate on and no certificate | The relay channel's socket appears in the data folder (mode 0600) and serves a request through the tunnel's PROXY header and TLS; stopping the Host removes it; with no certificate nothing starts and the Host serves at home |
| RA-45 | Gate on; a computer-use Host with its bridge secret; a route that exists on the Host but is on neither list | Through the relay: `/api/computer/bridge` 404 with and without the secret; the probe route and any group on no list 404; a refused group (computer, passwords, secrets, connectors, data controls, direct-only Talk including starting a phrase) 403 `not_available_remotely`; `/rpc`, a WebSocket upgrade and `/oauth/...` 404; every API group the web client calls is on the list, on the refused list or knowingly not there, or this test fails; from loopback every one is as before |
| RA-46 | Send a request through the relay with a PROXY header for a public address | The Host sees the address from the header, never the tunnel's loopback address; the status route says so; a header naming a loopback or unspecified address is refused |
| RA-47 | A direct connection to the relay listener; garbage, LOCAL-command, oversized and truncated headers; a header split into pieces; a forged header sent inside the TLS stream; 50 concurrent clients; quick reuse of ports | A direct connection gets nothing (no mapping); a bad header closes the connection and reaches nothing; a split header works; forged bytes are only data; each client sees its own address; no mapping is left behind; the socket is mode 0600 |
| RA-49 | Mismatched `Host`; a mismatched or foreign `Origin` on a change; `X-Forwarded-Host` and `X-Forwarded-Proto` spoofed; a Bearer token with no `Origin`; a cookie alone with no `Origin` | 421; 403; the forwarded headers change nothing; the Bearer request is served; the cookie-only change is 403; the device cookie on this channel is `__Host-ox_device` and `Secure` |
| RA-50 (typed code, gate off) | An active pairing code; many wrong and right pairing attempts through the relay | Pairing is not offered through the relay (403, no attempt counted): the active code stays valid for the person at the Host and for the home network's five-failure rule |
| RA-52 | More than 30 requests without credentials in a minute from one address | 429 for that address; another address and a request with a Bearer token are served; a made-up credential counts as none |
| RA-51 (typed code, gate `OPENOX_REMOTE_ACCESS_PAIRING`) | An active pairing code; wrong and right tries through the relay, at one address and several | One try a second for the Host and five an address while a code lasts (429 after); a wrong try never uses the code up; the right code pairs and sets `__Host-ox_device` (Secure, HttpOnly, Strict), which alone then reads the workspace; the code is single use; at home the five-wrong-tries rule is as it was |
| RA-68 (browser) | Chromium at the relay's own name through a fixture tunnel, trusting the test's certificate by its key alone; the Mac layout at 1280 and a phone at 390 in Chinese, dark | The pairing page draws; a wrong code is refused in the Host's words; the right code opens the workspace; a chat with the scripted model is answered; the only calls the relay refuses are the Connectors and Repositories lists a Settings page asks for (403 `not_available_remotely`) |
| RA-53 | Computer use on, a bridge not connected; the agent asked to use the Mac from a chat started through the relay, from a chat started at home, and from a chat that moves from one to the other | The relay chat's computer tool is refused at the action boundary with a reason the agent can say, though computer use is on; the home chat reaches the boundary after it (the bridge answer); a home message in the relay chat makes it a home chat again; with `OPENOX_REMOTE_ACCESS_SCREEN` the relay chat is not refused |
| RA-55 (part) | An unauthenticated call to the session route through the relay | No Host name, version or Profile in the answer, only that the device is not paired |
| RA-45b | Through the relay: groups named like object properties (`constructor`, `__proto__`, `toString`); a refused group spelled with empty segments, escapes or a trailing slash; a malformed escape; a served group spelled with an empty segment | 404 and never a crash for the property names; 403 for every spelling of a refused group, the same decision the Host's own dispatch would reach; 404 for the malformed escape; the served group is served |
| RA-47b | A peer at another loopback or LAN address presenting a mapped port number; a failure inside the admission decision | Only the stage's own address (127.0.0.1) can use a mapping: 403 for the rest; a failure refuses the request (500, `internal_error`) and says nothing of why |
| RA-51b | Wrong pairing tries written `/api/pair/`, `/api/pair/x`, `/api/%70air`, `/api//pair` (gate `OPENOX_REMOTE_ACCESS_PAIRING`) | The one-a-second and five-an-address throttle counts every spelling together, the way the Host reads the path |
| RA-52b | 70 requests without credentials from one address; 1,500 distinct addresses against a policy that keeps 100 | An address keeps at most the limit and one more time; one warning is logged for it, not one per refusal; only the limit's number of addresses are kept, the newest ones |
| RA-53b | A relay chat whose agent starts another chat; a home chat's message edited and run again through the relay; a branch made through the relay; the same agent at home | The new chat is relay work (its computer tool is refused; the mark is set); at home nothing is marked |
| RA-53c | Reading, favouriting or stopping a chat through the relay; a card answered through the relay; the same at home; reruns at home with and without new words; a message at home; a restart; another Profile's file | Only a message, an answered card or an edited message run again through the relay marks; only a message at home clears; a rerun starts as its parent was unless the person typed it at home; the marks are kept in `relay-chats.json` (0600) across a restart, and another Profile's file is not read |
| RA-53d | A follow-through set up in a chat that came through the relay, with a bridge connected; a check, then the condition met | The check's `open_app` and `observe` and the step's `open_app` and `act` are refused as from the relay, and the Mac is asked for nothing; the check's own chat is removed with its mark (the count of marks is as before the check) |
| RA-53e | A follow-through's PUT (off, on), PATCH and run, from home and then as the relay hands them to the Host | At home nothing is marked; through the relay each of the four marks the follow-through's chat |
| RA-53f | A follow-through naming a step to run without asking, set up in a chat that came through the relay; the same wait without a named step; the named step at home | Refused for the relay chat ("can't be set up from outside the home network"; nothing is made); the wait whose step asks as usual is made, and so is the named step at home |
| RA-53g | A task written through the relay and run; one written at home and run; one written at home, changed through the relay and run; one changed through the relay and then at home, and run; a relay-written task deleted | What a relay-written or relay-changed task runs in, and what its agent starts, is relay work (the run's chat is marked, the computer is refused); a task written at home, or changed again at home, is the person's own; deleting a task takes its record with it |
| RA-53h | 25 messages through the relay for chat numbers that are not chats; messages at home refused while the chat is working (plain and `requestId` forms) or empty; then accepted ones in both forms; a chat deleted; a damaged `relay-chats.json`, opened, written to, and used to start the relay and `startRemoteAccess` | Nothing is marked for a chat that is not there, so no real mark is pushed out; a refused message at home leaves the mark, an accepted one clears it, in either form; deleting a chat takes its mark; a record that cannot be read is not read as an empty one: it is kept as it is, the relay does not start, the Host goes on without it, and a removed file is read as none |
| RA-53i | A relay chat's agent sets up a one-time follow-up in its own chat (`ox.schedule.create`, the person having allowed it); the person then speaks in that chat at home; the follow-up is run | The task is recorded as relay-written; the chat is the person's own after the home message; when the follow-up runs its chat is marked again, so the chat its agent starts is refused the computer |
| RA-53j | A follow-through set up from a relay chat, with a bridge connected; the person then speaks in that chat at home; a check, then the condition met | The task is recorded as relay-written; the check's `open_app` and `observe` and the step's `open_app` and `act` are refused as from the relay although the chat is the person's own again, and the Mac is asked for nothing |
| RA-64 | Gate off | No listener, no socket, `/api/remote-access` 404, and the session route as before |

## Native push packet NP (decision 0086 CW-0; gate `OPENOX_NATIVE_PUSH` with `OPENOX_PUSH_RELAY_URL`, default off)

A message for an iPhone whose app is closed: the Host seals the notice's text with a key only the phone has and sends it, with the phone's Apple push token and a hash of the chat, to a small sender that holds the Apple key; the sender never sees the text. Cases use an isolated Host, a fake provider as the scripted model and a fake sender on loopback; the "phone" is a key and a token and opens what it was sent. The sender itself, the iPhone side (registration and the notification extension that opens the sealed text) and Apple's delivery are not covered here.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| NP-01 | Gate off (a sender set) | The registration route is 404 and nothing is sent when a chat finishes |
| NP-02 | Register a phone; a chat finishes | One request to the sender with exactly token, environment, a hash of the chat and the sealed text (no readable text anywhere in it); the key opens it to the kind, the chat and the notice's title and body; another key opens nothing; the registry file is mode 0600 |
| NP-03 | A phone that asked only for what needs attention; then for what finished, in Chinese; the Daily note sent now; then English | Nothing for a kind it did not ask for; the note arrives as finished work titled in the phone's language ("晨间简报", then "Morning note"), not the note's |
| NP-04 | The sender says the phone is gone; a paired device is removed; a restart; the phone removes itself, and another device tries to | The registration is dropped, follows its device out, survives a restart, and only the device that made it can remove it |
| NP-05 | The device's app is open and visible; then hidden | No message while it is looking; one when it is not |
| NP-06 | Registrations with a bad token, environment, key, kinds or language; a sender over plain http on another machine | 400 with a sentence each, nothing stored; the gate is off for such a sender |

## Coding runner packet CR (decision 0096, the command runner of 0086 CW-1; gate `OPENOX_CODING_WORK` with `OPENOX_FOLDER_ACCESS`, default off)

The agent runs a command in a folder the owner shared with editing allowed, inside a macOS sandbox (`sandbox-exec`; a profile that refuses everything not named). Reads: the system, the tools installed on the Mac, the shared folder and the command's scratch folder, and nothing else (not the rest of the owner's home, other volumes, the temporary folders or the Host's data); writes: only the folder, less the places that run later with the owner's own rights (`.git` itself, hooks, git config, `.git/commondir` (which would take git's hooks and settings from another folder), submodule, worktree and `info` directories, hook runners, editor and agent folders, environment and package-manager files), and the scratch folder; no network unless the person allows that command, and then addresses only (not other programs' sockets). It runs only in chats the person starts. Another program's arguments and environment (asked after by process number, the way `ps -E` does), the list of programs and other terminals' pseudo-terminals are refused; the process rules were verified on macOS 27.2.1 only, and each of the two sets of rules fails to close it alone. Cases run isolated Hosts with a fake provider as the scripted model, real commands and the real sandbox, so the macOS cases are skipped elsewhere; each leaves no scratch folder and no process behind. The test's home folder is in `/Users/Shared`, outside the temporary folders the sandbox hides anyway, so that the home folder's own rule is what is tested. Not covered here: pi as a child process, the Run card, steering, budgets, keep-awake, recovery after a restart, Linux containers, a real model's coding, `swift build` and other tools that write outside the project, linking a C program (this Mac's own linker can't read its newest SDK, with or without a sandbox), goal checks and quiet runs refusing commands (they share the condition the schedule case tests), macOS versions other than 27.2.1, and three residuals the second review found and that stay: a program of Apple's, or one that clears its own environment, that leaves the session (the marker can't find it), a bare repository made inside the folder under a name not ending in `.git` (its hooks and config are writable, which matters only if the owner runs git there), and a forged in-progress rebase whose todo list carries an `exec` line (matters only if the owner continues it).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CR-01 | Gate off, folder access on; and the gate on without Muse parity | `ox.code` does not exist; Permissions lists no `ox.code` action; the folder list has no `commands`; without parity there is no runner rather than one that can't tell a schedule's run from a chat the person started |
| CR-02 | A folder shared with editing; `pwd; echo hello; echo oops 1>&2; cat readme.txt; exit 3`; the same in a subfolder with a file written; then Deny | The card names the folder and shows the whole command; the result has exit code 3, the folder's path, stdout and stderr together and the file's text; the subfolder run wrote there; Deny returns `permission_denied` and nothing ran; Permissions lists "Run a command in a shared folder" and not the internet card (asked each time, not a setting); the folder list says `commands: true` |
| CR-03 | In a repository with a submodule's and a worktree's directories and a bare repository beside it: writes to the folder, to a folder beside it, `mv .git .g`, `git init --separate-git-dir`, hooks (`.git`, submodule, bare), `.git/config`, `config.worktree`, `.git/info`, `.git/modules`, `.git/worktrees`, `.gitmodules`, `.githooks`, `.husky`, `.vscode`, `.claude`, `.cursor`, `.env*`, `.npmrc`, `.yarnrc.yml`, `.yarn/releases`, `.pre-commit-config.yaml`, `lefthook.yml`, `.cargo/config.toml`, `.mcp.json`, `mise.toml`, `.git/HEAD` and `/tmp` | Only the folder and `.git/HEAD` are written; every other write is refused ("Operation not permitted") and leaves nothing; the files that existed are as they were; `.git` is still the directory; the test lists everything that leaked together and checks that each guard is tried by at least one path |
| CR-04 | Files in a home folder outside the temporary folders: `~/.ssh`, `~/Documents`, `~/Library/Keychains`, `~/.zshrc`, `~/.cache`, `~/.gitconfig`, a project beside the shared one, `~/.cargo/credentials.toml`, a config under another folder, `~/.aws` as a link into the shared folder, files in `/tmp` and `/var/tmp`, `/Volumes`, the Host's data folder; a tool in `~/.bun/bin`; `env`; a secret in the Host's own environment; another program (a Bun process, not one of Apple's) started with a secret in its environment, asked after by its process number | None of their contents appears (including what the `~/.aws` link points to); the other program's arguments and environment can't be read (`blocked`, not `secret-visible`); the tool runs; the Host's data folder can't be listed; the environment has no `OPENOX_` variable and `HOME` and `TMPDIR` are a scratch folder, which is gone afterwards; the folder's own file is readable |
| CR-05 | `sleep 29` with a 1-second limit; a command the person Stops; a command that starts a background process and ends | The first is `timedOut` within 8 seconds and its child is gone; Stop frees the chat and ends the command and its child; a process left in the background when the command ends is stopped |
| CR-06 | `seq 1 20000`; a line of 6,000 characters | The result is the last 32 KB, starts at a whole line, ends with 20000 and says `truncated`; the long line is cut at 4,000 characters with a marker and the next line is whole |
| CR-07 | An unknown folder; a read-only share; `cwd` of `..`, a hidden folder, a symbolic link out of the folder, a missing folder and a file; `./src/` | `not_found`, `permission_denied`, `invalid_argument`, `invalid_argument`, `permission_denied`, `not_found`, `invalid_argument`, and `./src/` runs; no card for a refusal |
| CR-08 | A chat that came through the relay | `unavailable` ("can't be run from this connection"), no card, nothing ran |
| CR-09 | A command that fetches from a local server: no network; `network: true` with Deny (after "Always approve" for the run); with Approve, twice; with the network allowed, a connection to another program's unix socket | Without it the server sees nothing; the network card is separate, shows the command, offers only Approve and Deny, is asked each time even after "Always approve" for commands, and Deny stops it; Approved, the command reaches the server, and the unix socket is refused and sees no connection |
| CR-10 | No `sandbox-exec` (the test names a missing one) | `unavailable` ("isn't available on this computer yet"), no card, nothing ran |
| CR-11 | A repository whose test fails; the scripted agent reads the file, runs the tests on a new branch, reads the failure, writes the fix and runs the tests and commits | Two cards, each with its command; the first result says FAIL and exit code 1, the second PASS; the commit is by "OpenOx agent" on `ox/fix-sum`; the owner's `main` has not moved |
| CR-12 | Two commands started together in one chat, in either order; four chats at once, each command taking three seconds | They do not overlap in a chat; while two run on the Host the other two wait (checked after 1.5 seconds), and never more than two run |
| CR-13 | `sleep 63` | It finishes with exit code 0 although a step is given a minute (the command's own limit applies) |
| CR-14 | A command running when the Host restarts, whose shell and child both ignore SIGTERM | Both are dead within 1.5 seconds: closing the Host kills at once and waits, not after the 3 seconds a stop gives |
| CR-15 | A command that starts a copy of itself in a session of its own and leaves it running (a dev server) | It was alive when the command ended and is stopped by the sweep that finds the run's marker in its environment |
| CR-16 | Two commands from one chat, then Stop while the first runs (with a card, and with "Always approve"); and a command whose card is open while the chat is marked as a relay chat, the share is removed, or the share is made read-only | After Stop the second neither asks nor starts; the changes are noticed when the card is answered and the command does not run: `unavailable`, `not_found`, `permission_denied` |
| CR-17 | `yes` with a 30-second limit | It is stopped at 64 MB, says `stopped` and `truncated`, ends with the marker line, and the result is under 33 KB |
| CR-18 | A schedule's run (consented through `OPENOX_PROACTIVE_MESSAGES`) tries a command | `permission_denied` ("only in chats the user starts"), no card, nothing ran |
| CR-19 | Two concurrent commands from one chat that both ask for the internet | Asked one at a time (run, internet, run, internet). Both cards of each pair show the exact command in the order observed by the server. Both endpoints are reached exactly once. |
| CR-20 | Settings › Connectors › Folders with the gate on, Mac 1280 English light and 390 Chinese dark; a read-and-edit folder and a read-only one; the picker; a folder changed to read only and back | The page says the agent may run commands, asks first and what the sandbox is; the read-and-edit folder says "Can run commands" and the read-only one does not, and it follows a change at once; the picker's read-and-edit choice says it; no unnamed control, nothing past the screen's edge; screenshots reviewed |
| CR-21 | The same page with the gate off | Nothing about commands, and the picker's choice is as it was |
| CR-22 | git, python, make, a compile-only `cc`, and a node in an nvm folder of the home; in a repository, branches called `ox/hooks`, `ox/config` and `config` and tags called `hooks` and `ox/config` | They run in the sandbox; the node of the nvm default is first on `PATH`; the branches and tags are made (they are files under `.git/refs`, not the git directory's hooks and config), with no refusal |
| CR-23 | A shared folder outside the home folder; a tool in `~/.local/bin`; the home folder listed and read | The way to the tool can be walked (the home folder and `~/.local` can be seen) and the tool runs; the home folder can't be listed and its files can't be read |
| CR-24 | The runner called with a Stop that came before it started | It never starts the command, and the same command without a Stop runs |
| CR-25 | Another terminal of the same user (a pseudo-terminal with a line waiting in it, as if just typed); a command reads it | `Operation not permitted`; the typed line is not read |
| CR-26 | Two writable shares, one inside the other; a command in the outer one moves the inner folder aside and puts a link to another folder in its place; then a command in the inner share, `ox.fs.list` and `ox.fs.write` on its mount | The inner share is refused (`permission_denied`, "has moved or changed since it was shared"), the command does not run, and neither file tool reads or writes the link's target |
| CR-27 | The shared folder is the whole home folder; a command writes a tool under `~/.nvm` and `~/.local/bin`, `~/.zlogin` and `~/.oh-my-zsh`, and a file in a project | The four are refused and nothing is made; the project's file is written |
| CR-28 | Two commands hold the Host's two slots; a third is approved and waits; the person blocks the action | The third does not run when a slot frees: it ends with `permission_denied` (the permission layer cancels a call whose rule changed) |
| CR-29 | Data controls › Reset on a Host that has shared a folder (and had a chat), then after the folder is removed | Reset completes (it answered a conflict about an unsupported object before), the share stays like the other settings Reset keeps; a share that was removed leaves an empty file and Reset still completes |
| CR-30 | A command of one line, of nine lines, of seven lines, of one 400-character line, one padded with blank lines and a control character, and one that asks for the internet, each asked about | The card's words carry the command: `$ ` and the first line, `> ` before each next line up to six, `… +3 lines` (`… +1 line`) for what is left out, a long line cut at 160 characters with `…`, the padding and the control character gone and no stray `> `; the internet card says it too; the Arguments still hold all 400 characters |
| CR-31 | The run card of a ten-line command on the Mac browser at 1280 (English, light) and a paired phone at 390 (English light, Chinese dark); open the Arguments | The command is drawn as code (no `$ ` or `> `) between the purpose and the sandbox sentence, with what was left out counted (`… +4 lines`, `… 另有 4 行`); no English on the Chinese card; the Arguments hold all ten lines, the command in a monospace font and the other values not; nothing wider than the screen; Deny stops the command and nothing is written (the screenshots read from the viewer's side) |
| CR-32 | A chat long enough to scroll on a paired phone at 390 (touch), three written files (the Files chip) and a run card waiting; the Mac-awake line arrives above the card and WebKit puts the list back where it was 33 ms after the page moved it (simulated; on the iPhone Simulator it happened for real) | Within a moment the list is placed again: the whole card is above the message box and the Files chip, and the middle of Deny's last line is what a tap would reach; without the change it stays 54 points short |
| CR-33 | `ox.code.start({ purpose, folder, name: "clock" })` in a folder shared with editing, Approve; then a command with `cwd: "clock"` that writes a file, commits and prints the branch | A "Start a project" card (Approve, Approve for this task, Always approve, Deny) that says the new folder, the repository and the branch `ox/clock`; the result carries the full path (`~/Project/clock`), the folder and `cwd`; `main` holds one empty commit "Start clock" by "OpenOx agent", the agent's branch is checked out, nothing is changed in the working tree, there is no hooks folder and no include, hooks path, filter, alias or template in the repository's configuration; the agent's own command then works and commits on `ox/clock` and `main` stays at one commit; "Start a project in a shared folder" is in Permissions; nothing is left in the folder beside `clock` (decision 0110) |
| CR-34 | Names of `""`, `.`, `..`, `.hidden`, `-x`, `a/b`, `a b`, `a..b`, `a.`, `a.lock`, `app.git`, `clock` followed by a line break, 65 letters and `Café`; a name that is already a file; a name that is a link to another folder; a folder shared for reading only; an unknown folder; Deny | Each bad name is `invalid_argument`; the taken ones are `conflict`; the read-only share is `permission_denied` and the unknown folder `not_found`; Deny is `permission_denied`; none leaves anything in the folder, in the folder a link points to or in the Host's temporary folders |
| CR-35 | `ox.code.start` with `OPENOX_CODING_WORK` off; from a chat that came through the relay; from a schedule's run | The first: `ox.code` does not exist and nothing is made; the second: no card and nothing is made; the third: `permission_denied` ("only in chats the user starts"), no card and nothing is made |
| CR-36 | The person's `~/.gitconfig` names a template with a hook, a hooks folder with `post-commit` and `post-checkout` hooks, signing on, another name, another default branch and `logAllRefUpdates = false`; then a link appears where the project goes while the Host is working (the test hook between git and the move); then a start that succeeds; then the same with the rename failing as it does between drives: a start that succeeds, one where a link takes the place before the copy, one where the copy fails | None of it is used: the commits are by "OpenOx agent" on `main`, the branch is `ox/safe`, no hook ran, the repository has no hooks folder and keeps git's own reflog; the link is refused (`conflict`) and nothing is made in the folder it points to; on another drive the folder is copied whole into a new one with the same repository and branch, a link that took the place is neither followed nor removed (`operation_failed`, nothing written behind it) and a copy that fails takes its folder away again; a share that moved while git worked is refused (`conflict`) and nothing is made in either place; no staging folder is left in the Host's temporary folders, after a refusal or after a start |
| CR-37 | The Start a project card on a paired phone at 390: English light, then Chinese dark; Deny | The title and the Host's sentence are in the person's language with no English left over on the Chinese card, nothing wider than the screen, the four options reach; Deny makes nothing (the screenshots read from the viewer's side) |
| CR-38 | A start whose card is open while the chat is marked as coming through the relay, then while the share is removed, then while it is made read-only, each answered with Approve; then, with a git that waits before its first step, Approve and (once git has begun) the share made read-only; and again with Stop | `unavailable`, `not_found` and `permission_denied` from the answer to the card; the share made read-only while git works and Stop while git works each end the start with nothing put in place and no staging folder left (the Host looks again, with the same check as before the card, just before the folder moves in) |
| CR-39 | `OPENOX_START_WITHOUT_CARD` on: starting a project in a folder shared for editing; then with the person's own Ask rule and with a Block rule; the person's own default of Ask for everything; the gate off; through the relay and in a schedule's run with the gate on; a chat that a schedule's run started and handed a task on to | No card with no rule of the person's, and the row's default is Allow; an Ask rule asks as before (the same card and four buttons); a Block rule refuses and makes nothing; a default of Ask for everything wins over the built-in Allow; with the gate off it asks and the default is Ask; the relay and a schedule's run are still refused; the chat that the run started still asks (a pending "Start a project" card, nothing made), because the Allow is for a request the person made (decision 0112 §1) |
| CR-40 | The order the real model took, with the gate on: a command approved for this task, a `git init` that fails, then the start | One card in all; the project exists with its branch; the approval history has the start as allowed by policy (decision 0112 §1) |
| CR-41 | The Muse-style Permissions snapshot with coding work on, with the starting default on, without it, and with coding work off; a choice for each action; a reset of the group; a name that is not a row of the group; the agent's own view of the action (`app/actions/ox.code.start.json`) with the gate on and off; a rule for another action before and after the reset | A group "Coding" with one row of two actions (commands Ask; starting a project Allow with the gate, Ask without); a choice is saved, shows as the person's own (Custom) and is the rule the cards use; the reset takes both rules away and leaves the other action's rule; `ox.code.network` is refused (400); the agent's view says Allow (inherited from the action's default) with the gate and Ask without; no group with coding work off, and a change of either action is refused (400) (decision 0112 §4) |

## Pairing packet PA

All cases use isolated Host data and an explicit client identity. Check the Host list and client screen together. Existing paired clients and Host history/files must remain unchanged unless the case explicitly revokes that fixture client.

| ID | Setup and user actions | Required visible result and invariant |
| --- | --- | --- |
| PA-01 | Unpaired browser opens the Host; close/back before Connect | No new authorized client, no workspace access, invitation not consumed by viewing |
| PA-02 | Mac Safari opens console, Add, Generate while invitation is active | Complete scannable QR inside visible scroll region; readable current code/expiry; one real replacement, previous code refused |
| PA-03 | Decode actual Host QR; open it in real iPhone Simulator Safari, Connect, first-use confirmation, send | Correct Host/workspace and disclosed fixture reply; Host shows that client and observed live web session; normal TLS |
| PA-04 | Slow Generate, overlap an old poll, close/reopen during generation | Pending feedback; old QR hidden; action cannot duplicate; late poll never restores old code; reopening is not blank |
| PA-05 | Generate commits but reply is lost, then explicit retry | No success-shaped old QR; clear uncertainty/recovery; retry creates one replacement; existing clients retained |
| PA-06 | Expired/replaced/used code, incorrect code, five wrong attempts | Actionable refusal, no client added or unauthorized content; new invitation can recover; single use and attempt limit retained |
| PA-07 | Host revoke dialog: cancel, then confirm one selected client | Cancel changes nothing; confirm removes only selected authorization and closes its sessions; old browser cannot fetch/send/reconnect; files/history retained |
| PA-08 | Client signs out, returns/back/refresh | No authenticated content/actions; other clients retained; fresh authorization required: remote browsers pair again, an authorized local console may reopen directly |
| PA-09 | Two clients attempt the same one-use invitation | At most one authorization succeeds, other receives refusal; no duplicate identity or cross-client credential transfer |
| PA-10 | User leaves while Connect is pending, including lost success reply | Cancellation before submission creates nothing; after submission outcome may be committed, never assert rollback; Host list remains authoritative, no automatic duplicate/replay |
| PA-11 | Unauthenticated/foreign-origin/missing-CSRF console actions, reused launch grant, private-LAN console access | Explicit refusal; no pairing/revoke side effect or credential disclosure; management remains loopback/OS-authorized |
| PA-12 | Console empty/list/detail/Host info/search/QR/revoke/stale flows in EN/ZH light/dark at compact, intermediate and desktop widths; inspect short recordings | Ox shared control/type/spacing/color roles, visible focus, accurate selected destination, full native Safari QR, every header action at least44px, long content without clipping; CLI activity is not a browser-session or physical-online claim |
| PA-13 | Already-authorized local console opens workspace with a fresh or returning browser while a phone invitation is pending; lose a committed admission response and explicitly recover | Direct workspace entry with a normal scoped cookie, no repeated Connect/pair-code screen, existing browser authorization reused, pending phone invitation unchanged; unauthorized/foreign/replayed/expired/wrong-Host/malformed grants fail explicitly; uncertain admission never silently retries or claims rollback |
| PA-14 | Walk the console and every reachable workspace page through normal navigation, including open/return/Back and local versus remote client entry; inspect shared sheets in actual Mac Safari | One meaningful navigation hierarchy per surface; visible page/workspace identity, truthful storage/access/model state and recoverable loading/empty/error states; inventory each route, review native sheet-body visibility and scrollability rather than accepting DOM presence or a passing subset |

Closing the Host QR sheet dismisses its view; it does not cancel or revoke an invitation. Regeneration invalidates an unused invitation; revocation removes a paired client's authorization. Tests must not present these different operations as the same action.

## Host lifecycle packet HL

| ID | Setup and user actions | Required visible result and invariant |
| --- | --- | --- |
| HL-01 | Double-click/open the console on fresh prepared data, then reopen while stopped/running | Console opens without Host listener, scheduled work or model calls; actual state retained, one owned manager, no duplicate Host or implicit enable |
| HL-02 | Start once, repeat rapidly/from another authorized tab, open workspace and pair a remote fixture client | Visible starting/running state, one listener/runtime, normal TLS/auth/cookie behavior; local entry reuses access and preserves the phone invitation |
| HL-03 | Stop dialog cancel, then confirm; reconnect an existing client after re-enable | Cancel changes nothing; confirm closes only owned Host sessions/work, console stays authorized and usable, data/identity/access survive; no interrupted-work resume promise |
| HL-04 | Start with occupied port or invalid/unreachable identity/interface, then repair and explicitly retry | Failed state with recovery; no success-shaped running status, leaked partial listener or hidden retry; console remains reachable |
| HL-05 | Unauthenticated/foreign/missing-CSRF lifecycle requests, conflicting/delayed/lost action responses | Explicit refusal or uncertainty; no unauthorized transition, duplicate action or stale poll overwriting newer state |
| HL-06 | Inspect default/devices/details/More information and each lifecycle state in desktop/compact EN/ZH light/dark | Status/control/access are primary; technical details secondary, no redundant navigation or clipping; actual screenshots/recording reviewed |
| HL-07 | Full engineering Stop, stale record, wrong bundle/PID and subsequent reopen | Only verified owned resources close; unrelated processes, owner data/identity and external workers remain; normal launch can recover without bypassing ownership guards |

## Connection packet CN

| ID | Setup and user actions | Required visible result and invariant |
| --- | --- | --- |
| CN-01 | Client loses its route to the test Host after pairing, then returns | Disconnected/reconnecting feedback, no fabricated success or logout; draft retained; same valid pairing recovers; session counts are observed connections, not physical online status |
| CN-02 | Client opens a cold Host URL while that route is unavailable | Explicit browser/connection failure, no stale workspace presented as live, no insecure/public fallback |
| CN-03 | Delay requests/responses and interrupt an authenticated read | Bounded pending/retry feedback; no duplicate user actions, no missing/duplicated committed content; recover after route improves |
| CN-04 | Send fails before reaching Host | Error is visible, unsent input retained, no hidden automatic replay; explicit retry sends once |
| CN-05 | Host accepts a send but response is lost | Do not label it definitely unsent or automatically resend; retain the text, show uncertainty and require a separate confirmation before repeating the same submission so the user can inspect committed history |
| CN-06 | Host revokes client while its route is unavailable; reconnect | No restored access with old cookie/token; fresh pairing needed; cached past content is not proof of authorization |
| CN-07 | Host stops/restarts with same data/identity | Honest temporary disconnect; existing valid clients/history/files survive; revoked identities stay revoked |
| CN-08 | Client outside reachable LAN, no outside route configured | Local URL cannot reach Host; settings clearly distinguish LAN from optional self-managed outside route; no automatic third-party relay or account enrollment |
| CN-09 | Client outside LAN with an explicitly configured approved outside route | Normal TLS and pairing/session behavior through that route; no workspace migration, credential leakage or silent route switching |
| CN-10 | Internet unavailable but reachable LAN remains | Local Host/scripted workflow does not need vendor login/relay; external model/tool calls must fail honestly, not claim local success |
| CN-11 | Physical phone disables all network, uses poor Wi-Fi, changes Wi-Fi/cellular, backgrounds/returns | Device/browser-level evidence for disconnect/recovery and persisted identity; test proxy failure is supporting evidence, not this physical-radio pass |

## Personal-agent Todo packet PT

The initial slice is opt-in with `OPENOX_PERSONAL_AGENT=1`; existing Hosts keep their current behavior. It delivers shared Agent/page Todo objects and one-time reminder handoff, not recurring follow-up, browser monitors, device delivery or 24-hour acceptance.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| PT-01 | Agent/page create, inspect, edit, complete/reopen and confirmed delete | One durable Host object and stable ID; tool writes honor real approval, page data matches receipts; no success text without save |
| PT-02 | Repeat create key, change its body, concurrent stale edits, restart | Same key does not duplicate, changed intent/stale revision conflict before mutation, actual data survives and deleted requests do not resurrect |
| PT-03 | One-time reminder, completion/change before dispatch, Host restart | Deterministic notification handoff uses no model; cancelled/unsent reminder suppressed, queued identity retained; handoff is not physical-device delivery |
| PT-04 | Preview off, existing data/schedules, bookmarked Tasks/Inbox route, then enable again | No exposed Todo tool, active Todo work or create/settings actions on a disabled page; stored data and old schedules unchanged; unknown/malformed input fails explicitly |
| PT-05 | Actual Tasks navigation, create/edit, stale or uncertain save, cancel/confirm deletion; EN/ZH desktop/compact light/dark | Inputs and focus survive recoverable failure, reminder time/zone are explicit, no duplicate submit or silent mutation replay; screenshots prove the visible result |

Use the existing workspace protocol with fresh data and a loopback scripted model. Render the Tasks list and create/edit/confirmation states through normal navigation in desktop/compact EN/ZH light/dark; test loading, error/conflict and recovery. No shared GPU workload is part of this packet.

## Conversational planning and Goal follow-through packet PF (V2 contract)

New behavior is additive behind the default-off `OPENOX_PROACTIVE_AGENT=1` gate, also requiring the original personal/Muse gates. The user selected: use an explicitly configured reminder time, otherwise save a Todo and ask once for this occurrence; a single answer never silently changes permanent preferences. Only explicit continuing research delegation proposes an authorized once-daily Goal follow-through. Existing Goals and schedules are not activated or migrated.

Use the original Todo/Goal/Schedule/Inbox/conversation/approval owners. Scope local-plan consent separately from each continuing Goal's public-research authorization; never replace policies with global Allow. Pin the selected model, bound work and context, preserve original denials/revocation and stop instead of falling back to another provider/model. External account actions, credentials, sending/publication, payments and permission/provider changes remain outside background research.

| Page | Planned change and truthful state |
| --- | --- |
| Main/Side chat | Native typed planning tools, user/client-local time context, original save receipts and object links; clear plan versus ambiguous discussion, missing-time question versus armed reminder. No fake assistant success. |
| Reminder detail / chat events | Same-ID reschedule/cancel and trusted originating-chat association; due events come from the original Inbox without inference. Unknown saves use original receipts rather than blind recreation. |
| Goals | Preserve outcome semantics and owner-only completion; distinguish a stored Goal from explicitly authorized follow-through, linking the original schedule rather than a copied job. |
| Agent Activity / Scheduled tasks | Actual next check/model/scope/latest result, pause/resume/cancel and needs-attention recovery; no-change, blocked reads, failed checks and useful progress stay distinct. |
| Foreground / notification entry | A visible due cue even when push is suppressed; return to the original chat/object, preserve delivery/read ownership and clear unsupported/denied/offline/late states. No unmatched primary destination or phone-delivery claim. |

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| PF-01 | Enabled native planning through an actual model/Host turn; repeated local operations, deny, invalid input and gate off | Original durable objects/receipts, one explicit reusable bounded local-plan grant where appropriate; original action blocks win, no completed Goal or implicit work, off behavior preserved. Scripted dispatch is not natural-language acceptance. |
| PF-02 | Missing/default time, client versus Host zone, local civil time, DST gap/fold, reload and follow-up | Real user-zone planning context and correctly saved instant; no guessed Host zone/time, one necessary clarification, no silent permanent default from an occurrence. Invalid/ambiguous time fails before side effects. |
| PF-03 | Native create/update, reschedule/cancel, stale/unknown result, restart and originating-chat view | Stable original identity/revision/receipt; cancel suppresses old unsent reminders, no blind replay, no canonical-history rewrite or false read/completion. |
| PF-04 | Near-future reminder in a visible/hidden/closed page, denied/absent push | Original model-free due queue exactly once; a real rendered foreground cue or truthful push result, not a fabricated assistant response or accepted-as-displayed claim. |
| PF-05 | Host recovery/late reminder, two clients, read, cancellation and device revocation | Original due/recovery semantics, dedup and explicit source navigation; fetch is not read, no new restricted-device dispatch or promised remote withdrawal. |
| PF-06 | Explicit continuing request, ordinary/old Goal, creation/approval/restart, pause/complete/delete, owner completion during an admitted public read | Only accepted Goal scope links to the original scheduler; the create tool owns the one exact standing confirmation, not a preliminary prose question followed by another grant. No implicit job from a saved Goal, automatic Goal completion or destructive cascade. Completion stops subsequent provider/tool admission and settles the original run as cancelled, not failed progress. |
| PF-07 | Change the global default, remove pinned model, run concurrently, revoke scope, exceed finite limits, inspect the scoped worker's actual model tool catalog | Fixed selected model and original submission/lease/claim; advertise only scoped public reads, target progress and original report, not execute/private files/unrelated planning. Original enforcement still rejects fabricated out-of-scope calls. Unavailable/revoked/expired work stops explicitly, no fallback, overlap, replay or unbounded inference. |
| PF-08 | Read actual controlled public sources, unchanged/changed/failed data, attempted file/credential/external writes, source identifiers in progress previews | Only approved public reads and target progress/results; a useful update needs original work proof, no-change stays quiet, blocked/failure is not no-change, page text cannot expand scope. Notification formatting must not corrupt literal identifiers such as IANA time zones. |
| PF-09 | EN/ZH desktop/compact Chromium/WebKit, actual success/failure/cancel/unknown/recovery frames | Keyboard/touch/focus, matched known Muse hierarchy and truthful control states; real rendered review, unknown reference details unverified, no fabricated whole-product similarity. |

Validation order: executable intended RED/checkpoint before production edits; minimal original-owner GREEN/checkpoint, affected/dependent medium packets, lint/six type projects/build and real rendered states. Actual natural-language/provider quality, OS/physical notification display and a live rollout require separate authorized evidence; current reminder/push baselines do not close them.

Planning-stage RED on `main`, 2026-11-19: the five maintained `Proactive PF-` workspace cases compile and execute, with five intended failures/24 assertions. Actual native Goal/Todo calls are unavailable, the original owner has no reminder-preferences route, and the model receives no client-zone planning context. Later consent/off/recovery assertions are not yet reached; Goal research/notification-display acceptance remains unexecuted. An earlier test-parenthesis syntax error was corrected and is not counted as RED. No production source changed before this run.

RED review: test/plan files only, +190/-3 LOC; production call-stack/complexity changes N/A. Five isolated fixtures use loopback CPU models, no real provider or shared machine. Additional fixture branches have no production performance cost.

Planning foundation GREEN, 2026-11-19: gated native Todo/Goal/Schedule entry points reuse `execute -> invoke -> original approvals/store`; date-only plans preserve their day without falsely arming a reminder, explicit defaults are separate, civil times resolve deterministically with gap/fold rejection, and trusted ordinary/typed/rerun input can carry client-zone metadata without rewriting user text. Source conversation association is stored for later notification projection.

Local-plan consent groups only non-destructive task/goal capabilities in a trusted submission. Original action policy is rechecked inside the original serialized approval snapshot; a queued denial-race reproducer fails before this repair and passes after. Declining setup suppresses other queued group capabilities until a fresh request, without deletion/completion/background/global permission grants. A separate valid RED/repair closes date-only API writes while the new gate is off. The clock fixture now strips the original provider-side timestamp before matching its exact current marker, rather than accepting stale request evidence.

Related 21-case packet passes569 assertions; after the additional declined-scope case, final affected/shared11 cases pass265 assertions, with normal lint/six type projects/build. Final clock identity checks are also rerun. These are CPU mechanics, not real natural-language quality or browser/phone delivery. Web client clock wiring, localized/rendered consent, due-time foreground/chat events and Goal-linked/pinned/bounded background work are still pending; no rollout or real model request.

Foundation review: only existing Linux adapter/Host files and maintained tests/plan change; no dependencies, database-owner/version replacement or native/shared-build input. New complexity is gated date/default validation and bounded consent resolution; recurrence keeps its existing earliest/fold and gap behavior, with strict one-time conversion sharing the same offset calculation. No new polling loop or scheduler is added. Optional tool schemas/prompt context add model-input overhead only with the gate on; day-only tasks have no timer.

Goal follow-through implementation contract: extend only Linux `ox.schedule.create` with an optional Goal ID. Explicit daily delegation uses the current conversation's selected model, explicit user zone, fresh bounded public-research context and the original paused draft/creation receipt. One specific standing confirmation grants only this schedule's background action, not global policy or arbitrary account access. Revocation, a missing model, disabled gate or a completed/missing Goal fences the original run before inference; normal schedules keep their original behavior.

Goal-run boundaries:12 original provider requests,32 operations,eight readable public sources and120 seconds per run. Reuse anonymous public fetch and isolated standard read-only search, with original denied-site/action checks; exclude private memory/identity/skills/files, credentials, other goals, arbitrary Browser/account actions and new local jobs. A report needs actual successful source observations; `updated` additionally needs this submission's real target-Goal notes commit and new source content or an owner-changed Goal. Persist the original schedule's check/baseline/outcome and use the original Inbox for a unique source-chat notice only on useful progress. No-change is quiet; failed/unknown is not no-change, model text is not a receipt, and interrupted work is never replayed automatically.

Six maintained PF-06–08 original-owner cases are added before production edits: pinned/default-switch/new source/no-change/completion; exact revoked/missing/off authorization; fake/failed evidence; private/unrelated-operation refusal; finite provider budget; anonymous search over a verified pre-existing fake account cookie. These are isolated scripted mechanics, not actual research judgement or real user account testing.

Goal-stage RED on `main@f18b086b`, 2026-11-19: all six cases compile and execute, six fail/54 assertions because the original schedule contract rejects `goalId` before creation. The normal anonymous-search fixture independently confirms its deliberately seeded shared-browser cookie before reaching that intended failure. Later scope/model/report assertions remain unreached. Review: two existing test/plan files, +196/-1 LOC, no production call-stack/complexity/performance change.

Goal-stage GREEN, 2026-11-19: the original scheduler now binds an explicitly delegated daily public check to the Goal, originating chat, selected model and user zone, after one exact standing confirmation. Original action/site denials remain effective; no provider/model fallback, account session, private-memory/identity/Skill/file access, unrelated Goal/task write or automatic Goal completion. Public search uses a fresh GET-only, public-egress, byte/time-bounded context and the existing standard dispatcher, not the owner's account context.

An actual source read and this submission's real original Goal notes commit are needed for `updated`; unchanged source checks preserve progress and send no update. Native termination is accepted only from the canonical validated report tool receipt, not fabricated assistant text. The original Inbox owns the unique source-chat notice and transport/read state. Explicit deadlines are honored before consent and by the original scheduler, never silently dropped.

Executed recovery exposed an SDK boundary: ordinary generation-hook exceptions are logged and do not stop forwarding. The guard now cancels the original generation and waits for its abort signal before throwing; the controlled model receives exactly12 requests and never a13th. Negative cases inspect full outbound model messages, with a separately proved normal-memory precondition. Research-fixture restart/lead-limit corrections are fixture issues, not product repairs. Initial optional-output/receipt-narrowing type errors are corrected without unsafe casts.

Scoped jobs require version2 of the same original schedule file. Version1 jobs still round-trip unchanged; the current off-gate Host preserves both kinds and refuses Goal execution. A falsely downgraded v1 header with scoped metadata fails closed without rewriting data or calling a model. The predecessor v1 reader rejects v2 by its original source contract; this is a safe-load fence, not executable old-Host/downgrade support. Do not roll back to an old Host while retaining scoped jobs without a reviewed recovery plan.

Evidence: related31 cases/797 assertions, then final scoped/legacy/Space16 cases/378 assertions, plus normal lint/six type projects/build. Eight maintained Goal cases include explicit deadline and scoped-format RED/GREEN additions. These are isolated CPU-scripted mechanics, not real provider judgement, OS/device display, full natural-language capture, visual/Muse acceptance or a running rollout. No real model/Spark operation.

Review: existing Linux Host/adapter/test/plan files only; no new runtime, dependency, native/shared-build input or second owner. Call-stack additions are original scheduler -> scoped model/tool admission -> original read/Goal handlers -> original report/Inbox, and original Browser manager -> anonymous standard search -> context close. New branches enforce scope/state/proof/format; loops and fan-out have12/32/eight/three-domain/120s ceilings. Optional context/schema and per-check browser overhead are gated; no added idle poller. Web clock wiring, foreground/chat reminder projection, localized/rendered consent and actual-model acceptance remain pending.

Browser vertical contract, frozen before UI edits: keep the existing quiet Muse-matched typography/tokens/rail and use no new primary destination. Main/Side chat projects actual original-owner saved plans and Inbox due/Goal events, clearly separate from assistant messages. A date-only card says a time is still needed; edit/cancel uses the same Todo and the existing protected editor, with server-side civil-time resolution. Choosing an occurrence time focuses the blank time control, not the task title, and its visible/accessible label does not promise a date picker. Visible pages get one persistent, actionable original-notice cue using the existing status surface; dismiss is local, not a read receipt.

Read ownership: identify proactive notice IDs separately from conversation-completion IDs, including retained notices while the feature is off. Only an actually visible projected event may be included in a paint acknowledgment; loading old/search content, scrolling above a new event, merely fetching, dismissing or a failed projection must not read it. Keep original epoch/focus/visibility/dialog/unknown-result checks and exact-ID recovery.

Per-page changes: browser API sends validated IANA client-zone metadata only for gated chat submissions; Notifications adds an optional permanent-time preference with read-only verification after an unknown save and no contradictory stale Saved toast; Goals and original Schedule details show actual bound follow-through/model/scope/check state, not completion or model servability. A running or cancelled check must not relabel a retained earlier report as its latest result; successful report time comes from its original receipt. Dedicated check conversations retain an actual original last-run link in their task details without becoming noisy ordinary Side chats. Localized EN/ZH copy,44px compact controls and original draft/focus/scroll protection remain required.

Before production changes, extend owning protocol PF-03–05 for local owner edits, model-free original-chat projection/no fake assistant/read and retained off-gate identity; extend PF-06 for actual background-run metadata. Exploratory gym packet `proactive` then covers real browser clock/save/consent, default preference unknown/check, focused foreground cue, projected source/draft/reload, scrolled-out unread versus visible read, Goal scope/process navigation and off compatibility in desktop/compact Chromium plus WebKit. Capture and actually review safe fixture success/failure/recovery frames; no real inference, private reference content, OS Push or physical-device claim.

Client-projection RED at `main@fd7ccc4f`, 2026-11-19: three maintained cases compile/execute and fail, with35 assertions, for unsupported owner civil-time editing, due notices still targeting the legacy Todo instead of the original chat, and missing trusted background-run presentation metadata. Browser rendering/clock/default/consent states are still to be reproduced in gym before their production UI edits. Explicit user-created branches of a check must remain ordinary visible Side chats rather than inheriting the internal background presentation role.

PF-06 mid-check completion RED, 2026-11-19: one maintained case executes11 assertions and fails after a real owner completion during an already admitted owned public read. Four controlled provider requests are observed instead of only the first admitted request; the original run becomes failed instead of cancelled. The fixture releases held reads in `finally`. Review: existing test/plan files only, no production call-stack change; two bounded fixture branches and cleanup iteration, with no production complexity or performance impact.

PF-06 completion GREEN, 2026-11-19: original model/tool admission rechecks the bound Goal, stops the original generation on owner completion and settles it cancelled. The already admitted public read may finish; no subsequent provider/tool work is authorized. All18 related proactive cases pass377 assertions; lint/six type projects/build pass. Review: the existing scheduler gains one completion branch and one original-owner Goal read per admitted model/tool operation, bounded by the existing12/32 ceilings; no new file, state owner, poller, runtime or native build input.

PF-07/09 browser status RED, 2026-11-19: the owned `proactive` gym completes31 desktop checks with exactly two intended failures: an actual running check and a checkbox-cancelled check both display the retained earlier no-change report. All11 controlled requests are local scripted traffic; completion still admits only its first request and creates no extra progress notice. Restoring the chat route before the off/restart check corrects a fixture-only timeout. Review: this checkpoint changes only the existing page/test contract; no production call-stack, complexity or performance change.

PF-02/06/09 viewer follow-up RED, 2026-11-19: actual compact screenshots expose a previous action's Saved toast beside an unknown preference save, and task Details lacks a direct original last-check entry. The extended owned desktop gym completes34 checks with exactly those two intended failures and11 local scripted requests. Model/tool cancellation and report-status corrections pass; real worker-history navigation remains unreached until the link exists. Review: this checkpoint changes only the existing page/test contract; production tree, call stack, complexity and performance remain unchanged.

PF-02/09 occurrence-editor RED, 2026-11-19: actual compact rendering shows the new time-only control still labelled Date and time and the existing title focused after Choose time. The owned compact gym completes39 checks with exactly those two failures and11 local scripted requests; time value remains blank, identity/civil-time/unknown/read/history/stop checks otherwise pass. Review: existing page/test contract only; no production tree, call-stack, complexity or performance change.

Browser-stage GREEN, 2026-11-19: saved-plan/time/consent, model-free due cue, exact visible-event read, source/draft/reload/unavailable recovery, permanent preference unknown/read-only check, Goal scope/report/history/no-change/completion and off/restart workflows pass37 desktop Chromium,39 compact Chinese/light touch and37 desktop WebKit keyboard checks. All48 captures and256 production-source hashes per run verify against the final tree; each run makes11 controlled local provider requests, not real inference. The maintained18 proactive cases pass377 assertions,14 original-owner dependents pass405 and three push cases pass174:35 distinct cases/956 assertions. Normal lint/six type projects/build pass.

Actual viewer review covers16 distinct fixture states, including the blank focused occurrence-time editor, unknown/verified preference, foreground/chat/reloaded/unavailable events, scoped standing consent, actual progress/result/history and running/cancelled checks. Viewer-found stale success, missing history entry and misleading focus/labels are corrected; original scope/model/deadline facts and existing Muse tokens/rail remain. WebKit uses native Space for its checkbox and the real View/read state before Details, not invented focus/visibility or relaxed read guards. Review:17 existing files, +444/-54 LOC, no file-tree addition, dependency, runtime, native/shared-build input or idle poller. Call-stack additions reuse original chat metadata -> submission, Todo/Inbox -> cached DOM/cue -> exact paint/read, original editor -> civil-time/Store, and Goal/task -> original report/history. Branches enforce gated timing/state/visibility/unknown outcomes; per-view owner reads and store-bounded projections add no model work. Reference detail coverage remains partial: no new numeric Muse similarity, natural-language quality, OS/physical notification, source publication, native distribution or running-Spark acceptance is claimed.

PF-06 real-inference RED at `main@264ac8e8`, 2026-11-19: an isolated, newly empty Workspace and native Gemini3.8Flash perform actual Chinese future-plan capture, same-object occurrence time, explicit default/reuse and model-free foreground arrival. The continuing MDN public-documentation request reads the real page and saves one Goal, but ends with a prose request for standing confirmation and creates no Schedule. Eight of nine scoped checks pass; all11 model requests have complete HTTP200 finish/usage receipts, with zero unknown. No scoped daily execution/no-change result is reached. The approved window is closed and unused13 expire; this is not permission to replay or bypass native consent. Before changing prompts, require direct tool-mediated standing confirmation for a clear delegation, with interval86400 when no daily clock was stated; a saved Goal alone still starts no work. Review: existing contract only, no production call-stack/complexity/performance change.

PF-06 native-consent GREEN, 2026-11-19: the same natural MDN delegation on the frozen two-string candidate creates a real Goal-bound daily task, pins the selected model and reaches exactly one original standing approval rather than a preliminary prose gate. Source hashes are frozen/verified;18/377 proactive cases,37 scripted browser checks and lint/six types/build pass. The separately approved packet uses nine complete HTTP200 finish/usage requests, no unknown; unused seven expire. Its first scheduled check is correctly stopped for an out-of-scope tool, so PF-07/08 execution remains failed/unaccepted, not a whole-packet GREEN. Review: two existing guidance strings only, +4/-2 LOC including this record; no new runtime, branch, owner, permission grant or file-tree addition, and only bounded prompt-text overhead.

PF-07/08 tool-catalog RED, 2026-11-19: the maintained original daily Goal case executes21 assertions and fails because actual scoped provider requests advertise24 tools, including execute, unrelated planning/publication and account Browser operations, rather than only the four permitted public-read/target-update/report tools. This matches the real worker's correctly blocked out-of-scope operation; enforcement is not to be weakened. Require the original SDK's model-tool selection to narrow dedicated checks, with normal tools restored for explicit owner branches/foreground follow-ups. New branch/follow-up checks remain unreached behind the intended catalog failure. Review: existing test/plan files only; no production tree/call-stack/complexity/performance change.

PF-07/08 catalog GREEN, 2026-11-19: one shared four-function list drives original SDK `modelTools` selection, scoped guidance and unchanged execution enforcement. Explicit owner branches/follow-ups restore normal tools through the original AgentDoc; no permission is widened. The owning case passes53 assertions and the related24-case packet passes560, including SDK rejection of a fabricated unadvertised execute call, normal owner catalogs, limits and legacy/Space paths. The old error-text oracle now checks the actual canonical refusal and no exposure/effects. Desktop37/compact39/WebKit37 browser mechanics and final lint/six types/build pass. A compact fixture had scrolled before the foreground dock reduced the viewport; it now waits for the real setup reply/dock layout and scrolls the actual card without changing focus/visibility/read guards. Review:+24/-8 LOC in six existing files, no tree/dependency/runtime/native-input/poller addition; bounded four-item selection and gated original metadata/AgentDoc operations only. Actual provider follow-through still needs its separate real run; this CPU GREEN is not that acceptance.

PF-08 progress-preview RED, 2026-11-19: real machine-authenticated research commits correct IANA identifiers, but the original notification Markdown preview removes intraword underscores. The owning maintained case executes43 assertions and fails with America/LosAngeles instead of America/Los_Angeles in its actual original Inbox notice. Preserve literal identifiers while retaining ordinary emphasis cleanup; original Goal notes/receipts are not to be rewritten. Review: existing test/contract files, no production call-stack/complexity/performance change.

PF-08 preview GREEN, 2026-11-19: the original formatter now removes paired emphasis rather than literal intraword underscores and decodes escaped underscores once. The same original Goal-notice case and read dependencies pass5 cases/154 assertions; encrypted push/visibility/revocation pass3/174; final lint/six types/build pass. Public source extraction legitimately escapes underscores, so both canonical literal and escaped representations are preserved without mutating notes/history. Review:+6/-1 LOC including records in two existing files; original call stack, no new branch/runtime/dependency/tree/native input, two bounded string passes only.

Actual scoped execution continuation at `8338ebec`, 2026-11-19: a16-request real-Gemini run creates one authorized daily scope and completes two real source checks with original no_change reports, unchanged Goal notes and zero update notices. A later owner-refined question is explicitly unexecuted at the run cap, not passed. A separate empty-existing-Goal case using native keyless machine ADC then completes6 real requests: natural delegation -> one standing grant -> actual MDN reads -> real target notes revision2 -> original updated report/commit -> exactly one source-chat notice and reload. All22 requests in these two runs have complete HTTP200 finish/usage receipts, zero unknown; no accepted request is replayed. The small requested JavaScript result is reviewed separately; these controlled original Run now triggers are not24-hour/sleep/physical-device, general factual/local-model or shared-Spark delivery acceptance.

## Proactive messages packet PM (Daily note, decision 0094; evening wrap-up, decision 0102; gate `OPENOX_PROACTIVE_MESSAGES`, default off)

The agent's own messages: Settings > General > Daily note makes one ordinary daily schedule on the Main chat; the note arrives there and in the Inbox without anyone asking. Host cases use isolated Hosts with a fake provider as the scripted model and the real agent loop and schedule engine; page cases use the Mac browser at 1280 and a paired phone at 390, English light and Chinese dark, with screenshots reviewed. With the gate off every page and route is as before (PM-01, PM-22).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| PM-01 | Gate on: a task made on the Scheduled page on, one made off then turned on, one the person has Blocked; then the gate off | The first two run by themselves and are Allow in Permissions; the Blocked one fails and stays Block; with the gate off a task made on the page still fails with no model request, no consent is recorded, and the routine routes answer 404 |
| PM-02 | Turn the note on, again, restart; no default model for one case | One schedule bound to the Main chat, next 07:30 in the Host's zone, consent Allow, nothing duplicated, all kept across restart; with no default model, 400 and nothing made |
| PM-03 | Send one now with a city | The Main chat gets a scheduled message marked "Morning note" and the agent's reply, unread; the Inbox entry is titled for the note and opens the Main chat; the request carries the city and the rules |
| PM-04 / PM-04b | Change time, city, language, clear the city, turn off, bad values, places in other scripts (दिल्ली, กรุงเทพมหานคร, a letter with a separate accent mark); then changes sent at the same moment, and a restart | The schedule and the next request follow; off pauses it and Send one now is 409; bad values are 400 and places with their marks are accepted; concurrent changes are applied one after another and all are kept, also after restart |
| PM-05 | Delete the schedule on the Scheduled page, turn on again | The routine reads off with its city and time; turning it on again makes the same schedule with its consent |
| PM-06 / PM-07 | The time arrives; the Main chat is mid-answer at the time | Written at its time with nobody asking, unread; a busy chat makes it wait (no failure, no extra request) and write when free; kept busy past the patience the day is given up without a failure and the person is told once |
| PM-08 / PM-09 | The provider refuses (three times); read the Inbox entry | Each failure is recorded and told as for any task, the first two leave it on for tomorrow and the third off; the Inbox entry reads once and stays read; no device is asked for a notification it has not allowed |
| PM-10 | The note waits for its busy chat; a city and language are saved; then it is turned off, on again and run; then deleted on the Scheduled page | A save that changes no time keeps the wait and today's note (the next try stays within the retry, the words change); off, on and delete each end the wait, shown as not waiting at once; the next wait starts with its whole patience (an old one would give the day up at once) |
| PM-11 | A note stopped by the person; one cut short by a restart (the file says it was running); three failures, the person turns it on, a restart, one more failure; two more failures and the person turns it on from the Scheduled page, one more failure; the person turns it off while one is being written | Stopped or interrupted leaves the routine on for tomorrow; three failures since the person last turned it on stop it and the failures before do not count, from Settings or from the Scheduled page's own switch; the time it was turned on is kept with the settings across a restart; a routine the person turned off during a run stays off |
| PM-12 | A message lands in the Main chat after the engine looked at it and before the note starts | The note waits and tries again (no failed run, no attention notice, no strike) and is written when the chat is free |
| PM-13 | The Host's time zone changes and the Host starts again | The routine keeps its time of day (07:30) in the new zone: its zone and next time move with the Host |
| PM-14 | The time and words are changed on the Scheduled page; Settings then saves the same values, switches the note off and on, and saves a new city; the schedule is deleted | Settings changes only what it was asked to change: the page's time and words stay through the same values and the switch; a new city makes the words again at the page's time; Settings reads the time the page showed after the delete |
| PM-15 | The Host answers only from evidence (the owner's configuration) with the plans gate on; the note is run; then a message of the person in the same chat | The note's request has the ordinary tools (the person's todos and goals among them), no classifying step before it and no forced tool call; the note is written in the Main chat; the person's message is still classified first |
| PM-16 | A task turned on by hand; the note turned on; a read with a rule of its own (Block); the allows removed and a restart; the note turned off and a restart; the gate off | Only the note's switch allows the three reads (goals, Feed, Ideas), and only the reads; the person's own rule is kept; the note reads todos, goals, Feed and Ideas with no card; a routine already on has the consent from the next start, one that is off has none; with the gate off nothing exists |
| PM-20 | Mac browser and paired phone: turn on, time, city, a bad city, Send one now, clear the city, turn off | The group, copy, fields, toasts and status text in both languages; a refused city says what to do and resets; no unnamed control and no sideways scroll |
| PM-20b / PM-20c | A save held on its way and the page drawn again meanwhile, with the browser not reporting a blur or change when the focused field is removed | The text the person is typing in another field comes through the redraw, still focused, and leaving it saves it; a refusal still on its way is told though the page was drawn again |
| PM-21 / PM-22 | No default model, turn on; gate off, open General | The Host's message, the switch back off, nothing made; no Daily note, no Evening wrap-up and the page never asks for routines |
| PM-23 | Evening wrap-up (decision 0102): list both routines, turn the wrap-up on, again, change its time and language, turn the note on too, restart; a `city`; no default model | Two rows, the note first, each off with its own time (07:30, 21:00); one schedule at 21:00 in the Host's zone bound to the Main chat with the person's consent, nothing duplicated; the note's is a second schedule in the same Main chat and the note's settings are its own; both kept across a restart; a `city` is refused with "enabled, time and language" and changes nothing; no default model makes nothing |
| PM-24 | Send one now for the wrap-up, English and then Chinese | The Main chat gets a scheduled message named "Evening wrap-up" and the agent's reply, unread; the Inbox entry is titled `Evening wrap-up` / `晚间回顾` and leads to the Main chat; the request has the wrap-up's wording and no weather or note wording, in the person's language; the next one stays tonight's |
| PM-25 | The wrap-up on alone, then the note on, each off in turn, the allows removed and a restart; a rule of the person's own (Block) for the goals | The wrap-up's switch allows only the goals read it needs and nothing that writes; the note's adds the Feed and Ideas reads; a restart gives each live routine its own set back and nothing when both are off; the run reads the todos, the scheduled tasks and the goals with no card (the first two are not guarded by any permission); a Block rule is kept and that read is refused while the others are read |
| PM-26 | The Main chat is in use at the wrap-up's time, then free; kept in use past the patience | It waits, then is written, with no failure; the day is given up with one notice titled and worded for the wrap-up (English and Chinese, "tomorrow evening"), and none for the note |
| PM-27 | The wrap-up's time arrives; then the same with `OPENOX_ROUTINE_LATE_MS=0` and the note due at the same minute | Written at its time and tomorrow is the next; with nothing allowed to be late the note is written and the wrap-up is skipped: no request, no failure, no notice, tomorrow's time, one log line |
| PM-28 | The note fails three times; the wrap-up fails once; one is turned off; the note's schedule is deleted on the Scheduled page | Only the note stops; the wrap-up's one failure leaves it on; turning one off or deleting its schedule leaves the other on |
| PM-29 | Mac browser at 1280, English light: both groups; turn the wrap-up on, change its time, Send one now, turn off | The group, copy, fields, toasts and status in English; no city row; the note's group is as before and stays off; the request is the wrap-up's; no unnamed control |
| PM-30 | A paired phone at 390, Chinese dark: the same | Native copy, every control named, nothing wider than the screen |
| PM-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host: General, Models, Usage and the picker | As in the browser (MC-32 in the business repository's models plan); the Daily note on, a city typed and saved by leaving the field. Driven by hand with `idb`, not a repeatable test |
| PM-S2 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the gate on: General | The Evening wrap-up group is under the Daily note; the switch and the time save; Send one now writes into the Main chat |

## Finished-task line packet FL (decision 0097; gate `OPENOX_PROACTIVE_MESSAGES`, default off, and off for each person until they turn it on in Settings › General › Finished tasks)

When a task the person scheduled finishes by itself, the Host adds one line to the Main chat: the task's name, the start of its result and an Open button to the chat it ran in. It is a Host line of the family the follow-through lines belong to: no model call, no second notification, not part of the agent's memory. The line is written by the schedule engine once a run is recorded as succeeded (so it can never say "done" for a run the engine records as failed). Host cases (`proactive.test.ts`) use isolated Hosts with a fake provider and the real schedule engine; page cases (`proactive-page.test.ts`) use the Mac browser at 1280 and a paired phone at 390, English light and Chinese dark, with screenshots reviewed. With the gate off nothing exists (FL-01, PM-22).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| FL-01 | Gate off; the switch saved in the Host's settings by hand; a task finishes | `GET` and `PUT /api/routines/finished-line` answer 404, no line is written |
| FL-02 | Gate on, the switch never touched; a task finishes | `finishedLine: { enabled: false }` beside the note's row (the note's row is unchanged and first); no line; the run's own chat and its one Inbox entry are as before |
| FL-03 / FL-03b | Switch on; a task with a long reply finishes; the next message in the Main chat. Then a Main chat with something unread, and one the person has read | One line: kind `finished`, the task's name, the schedule, the chat it ran in, at most 240 characters of the reply cut at a whole word with an ellipsis; the run's chat notifies once and nothing is said for the Main chat; the next request in the Main chat carries no history from the line and not the schedule id; the Main chat stays as read as it was in both directions, and a reply that arrives later is new as any reply is |
| FL-04 / FL-04b / FL-04c / FL-04d | One-time, daily, weekly, every day, every week; hourly and 86 399 seconds; the Daily note; a task the agent set up from the Main chat; a refused run; a Goal's check; the note's task bound to a chat that is not the Main chat; a watch with a stop condition checked twice with nothing found and then met | The first five each make a line, in order; the day boundary is exact (86 400 s counts, 86 399 s does not); none of the others make a line, and a task after all of them still does; the refused run still says "needs attention"; the note is excluded by its own identity as well as by running in the Main chat; a watch makes a line only for the run that meets its condition and completes it (the checks before it are successful runs that found nothing and leave none) |
| FL-05 | Eleven tasks in a day; a restart; ten more; the day passes (shortened to ten seconds by `OPENOX_FINISHED_LINE_WINDOW_MS`) | Ten lines and no eleventh, no complaint, and the eleventh's own chat and Inbox entry as usual; a restarted Host counts from nothing; once the day has passed the earlier ten no longer count |
| FL-06 | The switch turned on together with the note's time and city; a restart; bad bodies; turned off and on; a bad value in the Host's own settings | All three changes are kept and the note is as the person set it; only exactly `{ enabled: true }` or `{ enabled: false }` is taken (anything else is 400 and changes nothing); `DELETE`, `GET` and a sub-route of it are 404; off stops the lines, on starts them; a string in `host.json` is not "on" |
| FL-07 | No Main chat; then the Main chat mid-answer when a task finishes | Nothing is written and no Main chat is made for it, with no warning in the log; with the Main chat in use the line is written and is not lost |
| FL-08 | Mac browser and paired phone: Settings › General › Finished tasks | Its own group after the Daily note's, off by default, saved on the Host and after a reload, a refused save is told and the switch is what the Host has; the Daily note's group is as it was; English and Chinese copy as designed; no unnamed control and no sideways scroll; screenshots reviewed (EN 1280 light, ZH 390 dark) |
| FL-09 / FL-09b | Mac browser and paired phone: the Main chat open when a task finishes; a line after an ended follow-through wait | The line arrives by itself, names the task (and says "Finished: " / "已完成：" to a screen reader), shows the start of the result and an Open button named for the task; it is there once after a reload; Open goes to the chat the task ran in where the whole result is; long unbroken text stays on the screen; a line with no words says "Done." / "已完成。"; screenshots reviewed (EN 1280 light, ZH 390 dark); a finished line after an ended wait leaves its Keep waiting button where it was |
| FL-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host: Settings › General › Finished tasks and a line in the Main chat | As in the browser, with Open leading to the run's chat. Driven by hand with `idb`, not a repeatable test |

Residuals, stated plainly: a Goal check that **succeeds**, a Space update and a follow-through that finish are excluded because their replies are never recorded for the line (only a plain task's is); FL-04b drives a Goal check that finishes at the model but is recorded as failed, so it pins that a Goal check makes no line but cannot tell the two guards apart, and a successful check, a Space update and a follow-through are not driven here (they need source reads, a bound Space and the computer). A stopped or paused task is not driven either: its reply is never recorded, which a refused run shows too. The strict `true` reading of the switch has three layers (the row, the engine and the settings load), so no single one can fail FL-06. `closed` and a content change in progress stop the line as they stop the engine; neither has its own case. The read mark is decided and written in one step with the line (a reply landing in between cannot be marked read unseen); that interleaving is not driven, only the two ends it must keep (FL-03b). The "no line" checks wait 0.8 s after the run is recorded, which a very slow machine could outlast. The cut of a reply's start is pinned by its own unit case in `linux-host-notification-preview.test.ts` (240/241, on a space, inside a word, no spaces, a character outside the basic plane). Not physical-device, shared-Spark or real-provider acceptance.

## Send-while-working packet SW (decision 0098; gate `OPENOX_SEND_WHILE_WORKING`, default off, needs `OPENOX_CLEAR_STATUS`)

While a chat works, the composer takes a message: the Host keeps it in a small file beside `host.json` and shows it as the person's bubble with the offline queue's words ("Waiting for OpenOx to finish", Cancel). When the chat is free it goes, one at a time and in order, as the person's own message through the Host's ordinary send (the same routing, permissions, notification and hooks as a message typed then). After a stop (the person's, the Mac's or the Host's closing) nothing starts by itself: the held messages are put back in the box of the first device that shows the chat. Steering a turn that is running is not built (the evidence routing finds a request's route by the newest user message). Host cases (`send-while-working.test.ts`) use isolated Hosts with a fake provider whose replies the test holds; page cases (`send-while-working-page.test.ts`) use the Mac browser at 1280 and a paired phone at 390, English light and Chinese dark, with screenshots reviewed. `OPENOX_QUEUE_SWEEP_MS` shortens the 2-second sweep that sends what a restart left waiting.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| SW-01 | Gate off; gate on without clear status; gate on and a message that does not name itself, or names itself badly | A working chat answers 409 as before, the view has no `queued`, the settings no feature, the routes 404 and no file is written; with the gate on, only a message with a valid `queue` id waits (a bad id is 400) |
| SW-02 | A message to a working chat | 202 with its id; listed in the view (words, files, time); the model gets nothing while the run works (several sweeps); the file beside `host.json` has it (mode 600); the first request goes on |
| SW-03 | Three waiting messages, one with a file; the run ends | They go one at a time in the order sent, each as a user message after the earlier answers, the file named in the message, the list empties, never two requests at once |
| SW-03b | The sweep set to a minute; a message waiting when the run ends | It is sent as soon as the run ends, not when the sweep comes round |
| SW-04 | Cancel one of two; another chat's id; an id that went; an id that never was | The words and files come back in the response; it is never sent; the other chat cannot take it; 404 for the rest |
| SW-04b | Cancel asked twice (the first answer was lost); then an item that went | The second answer has the same words and files (for a few minutes, so a lost answer does not lose them); an item that was sent answers 404 |
| SW-05 | A stop with two waiting | Nothing is sent afterwards (several sweeps); both show as `held`; take returns them in order, once, and the list is empty; another chat's take is empty; a message sent afterwards goes straight away |
| SW-05b (Mac) | The Mac's own Stop on a run it leaves to finish normally, with a message waiting | Nothing is sent after it; the words stay held for the box |
| SW-05c | The stop request while the run ends normally in the same moment | The line is held before the run is stopped, so the next message does not start |
| SW-06 | A message that finds the chat free; the same id again, while it waits and after it went | Sent as an ordinary message (no `queued`); a repeat is accepted without a second copy or a second request |
| SW-07 | A sixth message; an empty one, an oversize one, a skill | The sixth is refused plainly and the first five are kept; the others are not queued |
| SW-08 | The Host closes with messages waiting; a file left by a Host that died; a file that cannot be read; another Profile's file; damaged items | After a close (a stop the Host makes) they are held, not lost; after a death they go in order once the chat is free; an unreadable file is left alone and the chat answers busy as before; another Profile's is ignored; a damaged item is dropped and the rest kept |
| SW-09 | Delete a chat with waiting messages; Data controls › Reset | Its messages go with it and the file is rewritten; Reset clears all |
| SW-10 | A message to the Main chat while the Daily note is being written | It goes after the note, as the person's own message |
| SW-11 | A relay-marked chat: a message from home; one that came through the relay | Home makes the chat the person's own when it goes; the relay's leaves it the relay's |
| SW-11b | A relayed message waiting behind one from home | When it goes it still leaves the chat the relay's (the home one cleared the mark first) |
| SW-12 | The first request is refused by the provider | The next message is still sent |
| SW-13 | A waiting message asks for an action that needs a card | The card appears when it goes, and denying it leaves the action undone |
| SW-14 | Two working chats with messages waiting; a stop in one | Each message goes to its own chat in order; the other chat's line is not held |
| SW-15 | A message asked to go twice at once | One request at a time, in order; none refused, none lost |
| SW-16 | A start that is refused (not for a busy chat); five tries | The message keeps its place and goes on the next try; after five it is held and given back |
| SW-17 | A message with a name that meets a chat that has just become busy | The retry is sent, not swallowed; a start refused for busy goes into the line |
| SW-18 | A chat removed behind the line's back (by the agent, or a schedule) | Its held messages go with it |
| SW-P1 | Mac 1280 English light, paired phone 390 Chinese dark: a working chat; words in the box | An empty box is Stop; words make it Send; Enter (wide) or the button sends; the bubble shows the offline queue's words and Cancel; the box is empty and Stop again; when the chat is free the message goes and its answer arrives; no horizontal scroll |
| SW-P2 | A stop with two waiting | Nothing is sent; the box has their words (two paragraphs) and the line "What was waiting to send is back in the box."; Send sends them as one message |
| SW-P3 | A file and words; Cancel by keyboard | The bubble names the file; Cancel returns the words and the file chip; nothing is sent; every control has a name and the line is a status |
| SW-P4 | Gate off, words in the box while it works | Stop stays, Enter does nothing, nothing is sent |
| SW-P5 | An edit open when another device makes the chat work | The button stays Stop and Enter sends nothing |
| SW-P6 | A long message waiting on a 390-point phone, both languages and themes | The bubble, the line and Cancel fit and wrap, the target is at least 24 points |
| SW-P7 | After a stop with two tabs open, one in the background | The held messages go to the box of the tab that is being looked at, not to a background tab that reloaded first |
| SW-P8 | Typing while a message is on its way; a message the Host does not take | What was typed meanwhile is kept; a refused message comes back to the box with the reason |
| SW-P9 | A message written while the Host was away, still waiting on the device; then a new one | The new one does not jump ahead of it into the Host's line; the device's own order is kept |
| SW-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the gate on: type while it works, the bubble, Cancel, a message that goes after the run | As in the browser. Driven by hand with `idb`, not a repeatable test |

## Run-signals packet RS (decision 0099; gate `OPENOX_RUN_SIGNALS`, default off, needs `OPENOX_CLEAR_STATUS`)

The line under the agent's name says "Running a command" for a command step and adds how long the request has worked ("· 12 min"), and a request the person made that fails raises one notice (Inbox, Web Push, native push `failed`) with a fixed sentence by cause. The stuck signal, budgets, keep-awake and the Run card are not part of it.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RS-01 | Gate off; gate on without clear status | The view has no `runStartedAt`, the settings no feature, and a failed request raises no notice |
| RS-02 | A working chat; the request ends; a stop; the next request | `runStartedAt` is the request's start while it works and stays the same; absent once it ended or was stopped; the next request has its own |
| RS-03 | A request whose key is refused | One notice with the chat's title and the sentence in both languages, opening the chat; none of the provider's words, keys or paths; one per failed request |
| RS-04 | A limit, an unreachable server and any other failure | Each has its own fixed sentence in both languages and none of the provider's words |
| RS-05 | A stop; a completed request; a temporary chat | No failure notice for a stop or a temporary chat; a completed request raises the finished notice, not a failure |
| RS-06 | A routine's note that fails | No failure notice: the Scheduled page and the note's own retries are where that is told |
| RS-07 | The Main chat's request fails | The notice is titled by the request, as a finish is |
| RS-08 | A follow-through's own final step fails; the turn an answer to a waiting card starts fails | No second notice for the follow-through's step (it tells of its own failure); one for the person's answer turn, named by the card |
| RS-09 | An account's token that cannot be refreshed (`invalid_grant`, `invalid_token`, "sign in again") | The sentence for a refused sign-in, not "something went wrong", and none of the provider's words |
| RS-10 | A start refused in a working chat, three times | Nothing is kept for the refused requests; the working request's own is removed when it ends |
| RS-P1 | Mac 1280 English light, paired phone 390 Chinese dark: a step that runs a command | "Running a command" / 正在运行命令; "Thinking" without the gate |
| RS-P2 | A request that works for a minute, an hour and more; a card waiting | The time is added from the first full minute (60 s), updates itself at the minute with no new read, shows hours and minutes; nothing while a card waits |
| RS-P3 | A long status with its time at 390 | One status element a screen reader hears whole; it stays inside the header |
| RS-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the gate on: a command step with its time | As in the browser. Driven by hand with `idb`, not a repeatable test |

## Run-limits packet RL (decision 0100; gate `OPENOX_RUN_LIMITS`, default off, needs `OPENOX_CLEAR_STATUS`)

A request the person made pauses, at the end of the step it is on, once it has worked its hour (30 minutes to 8 hours, chosen in Settings › General › Long runs; time the computer slept or the run waited for a card does not count) or taken five steps a minute of it, and the chat gets a line with the totals and a Keep going button that sends the person's own message. A small file beside `host.json` keeps the requests that are working, so a quit, an update or a crash while one worked leaves an Interrupted line with Continue. No token or money budget, stuck signal, keep-awake or Run card.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RL-01 | Gate off; gate on without clear status; the limit knobs set | No request is limited, no file is written, `/api/run-limit` answers 404 (GET and PUT) and the feature is absent; with the gate on the feature is offered and the setting reads 60 |
| RL-02 | A request whose model asks for five tools, a step limit of two | Two ran; the chat is free with one limit line (`cause: steps`) and no Stopped mark, answer or error; nothing goes on by itself; the next request's history carries two results |
| RL-03 | A step that is running when the time limit passes | The chat stays busy with no line until the step ends; then it is paused (`cause: time`); the step's result is in the history |
| RL-04 | A pause | One Inbox entry with the chat's title and the fixed sentence in both languages, opening the chat; `needsAttention` once to a registered phone, sealed; nothing more |
| RL-05 | The person's next message after a pause, twice, then a request under its limits | A new allowance each time (two more steps, a second line); the last ends with no line; two steps ran in each paused stretch and one in the last |
| RL-06 | A routine's note that takes more steps than the limit | Never paused; no line, no record |
| RL-07 | A stop by the person | The Stopped mark, no limit line, no notice, the record removed |
| RL-08 | A message waiting when the request pauses | Held, not sent; the person takes it back with the routes of the send-while-working packet |
| RL-09 | The clock of work, in isolation | Ticks add their time; a three-hour jump adds three ticks, a clock put back nothing, a waiting card nothing; the limit is reached by work alone, the time first; the step count is exact |
| RL-10 | A card waits for twice the limit and is answered | Not paused while it waits or after; the request finishes with its answer and no line |
| RL-11 | A working request; it finishes; another fails | The file has it (mode 600, its chat), `seen` moves each beat, and the record is gone when the request ends |
| RL-12 | A record left behind, then a restart, then another; a graceful close during a request | One `cutShort` line at the time last seen, one Inbox entry, an empty file; nothing more on the next start; the close keeps the record and the next start says so |
| RL-13 | The setting: read, saved, six bad bodies, a restart; thirty minutes | 60 by default; a body that is not one of the five choices answers 400; kept across a restart; 30 minutes allow 150 steps and the next is never started |
| RL-14 | A record of a deleted chat; a bad record; a record older than two weeks; another Profile's file; a file that cannot be read; Data controls › Reset | No line and no error; the unreadable file is replaced with a warning and the Host starts; Reset removes the file |
| RL-15 | The time limit passes while the model is writing: the reply is an answer; the reply asks for a step | An answer ends the request as it would have, with no line; a step runs and the request pauses after it; nothing is cut and nothing says Stopped |
| RL-16 | A Stop by the person on a request already past its limit | A Stop: the stopped mark, no pause line, no notice, the record removed |
| RL-17 | A reply that asks for three steps at once, a limit of one | All three run, the request pauses with 3 steps, and no call is printed as stopped |
| RL-18 | A pause that lands while the next reply has not shown a word | No Stopped, no empty answer, nothing left waiting at the model; the next message continues from the step's result |
| RL-19 | A request that finishes while the Host is closing; one that the close stops | The finished one is not cut short and its record goes; the stopped one keeps its record |
| RL-P1 | Mac 1280 English light: a paused chat; Keep going | The line (Paused, the text, the button); the button sends the person's own words, a new request starts, the line stays without the button, with no reload |
| RL-P2 | Two pauses; a message after them; a reload | Only the newest line has the button; a message takes it away and a reload does not bring it back |
| RL-P3 | A record left and a restart: the chat | The Interrupted line with the clock time in the page's language and zone, and Continue, which sends the same words |
| RL-P4 | Phone 390 Chinese dark: both lines | In Chinese, no sideways scroll, the button at least 36 points tall, the words it sends in Chinese |
| RL-P5 | Settings › General › Long runs on the Mac (English) and the phone (Chinese dark); a choice; a reload; the gate off | Title, five options and footnote in both languages; the choice is saved and kept; without the gate the group is not there |
| RL-P6 | A message the Host does not take | The button is disabled while it is on its way; the error shows with the reason in its details; the button comes back; the second try goes through |
| RL-P7 | Lines of both causes with 1 h, 30 min, 2 h 5 min, 1 step and 214 steps, in both languages | Whole minutes and hours, "1 step" against "N steps", and a step limit with its work |
| RL-P8 | Interrupted lines from now, two days ago and twenty days ago | The time alone for today, the weekday within the last week, the date before that |
| RL-P9 | A choice of hour the Host refuses | The error is told and the group is drawn again from what is saved |
| RL-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the gate on: a paused chat; the setting | The line and Keep going as in the browser; the Long runs group is there. Driven by hand with `idb`, not a repeatable test |

## Keep-awake packet KA (decision 0101; gate `OPENOX_KEEP_AWAKE_RUNS`, default off, needs `OPENOX_RUN_LIMITS`, macOS only)

Once a request the person made has worked for three minutes the Host asks macOS not to sleep from idleness (the system's own `caffeinate -i -w <the Host's process>`), lets go 30 seconds after the last such request ends, and says so once in the chat. The test Hosts name a small script as the tool (`OPENOX_CAFFEINATE`), so no test holds the Mac awake.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| KA-01 | Gate off; run limits off; clear status off; the tool's program per system | The stand-in is never started and no line is written, with a request that works for longer than the delay; macOS has `/usr/bin/caffeinate`, another system none unless one is named |
| KA-02 | Short work; then a request that works for longer than the delay | Short work holds nothing; the long one starts the tool once with `-i -w` and the Host's process id, however long it goes on, and its chat has one `awake` line |
| KA-03 | A request ends; another starts within the delay; a stop; a failure | The hold is still there within the release delay and goes after it; the second request does not start a second hold; a later long request holds again with a new process |
| KA-04 | Two chats working | One hold, one line in each; the first to end does not let go, the last does |
| KA-05 | A tool that is missing; then there | A warning at most once a minute, no line, the request is not affected; once the tool is there the next check holds and says so |
| KA-06 | The Host closes while holding; a routine's note that takes long | The tool is ended with the Host; a scheduled run never holds and has no line |
| KA-P1 | Mac 1280 English light, phone 390 Chinese dark: the line | One sentence ("Keeping your Mac awake while this runs." / 运行期间，Mac 不会休眠。), a status element, no button, no sideways scroll |
| KA-S1 (manual, the owner's Mac) | `pmset -g assertions` during and after a long coding run | The hold shows while it works, with `caffeinate` as the Host's child, and is gone after the release delay |

## Run-card packet RN (decision 0103; gate `OPENOX_RUN_CARD`, default off, needs `OPENOX_CODING_WORK` and `OPENOX_RUN_SIGNALS`, macOS only for the commands)

What the agent's commands in a chat are doing, kept in the Host's memory (never written to disk, never given to the model): the Host's `GET /api/conversations/{id}/commands` and a `commands` event, and a card below the chat's header (Coding · folder, the state, the latest command's purpose, Open, Stop) with a sheet of each command's line and output. The relay refuses the route (RA-45, in the relay's own file). The Host cases run the real sandboxed runner and the page cases drive the Host's own record with a clock they move on.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RN-01 | Gate off; gate on without the runner; gate on without run signals; then everything on | No route (404), no `runCard` in the settings, no event, and the runner's result for the model is the same in every case; with it on a quiet chat has an empty record and an unknown chat is not found |
| RN-02 | A command that prints, waits and prints | While it runs: running, its output so far and when it last printed; at its end its code, its time and the whole of what it printed, equal to what the model got; the Host's own clock is in the answer |
| RN-03 | Failed (exit 2), timed out, stopped by the person | Each state with what it had printed; the chat's own Stop ends the command and the state reads Stopped |
| RN-04 | Several commands in one request, one in a folder inside the share; then the next request | In order, the latest last, each with its folder; the next request's first command replaces them (the request is the Host's own id, not the call's) |
| RN-05 | 22 commands in a request; output over 32 KB; control characters; more than five chats | The last 20; the tail with a cut flag, whole lines, 32 KB at most; control characters dropped; the chat used least recently leaves first and one used again stays |
| RN-06 | A command that prints fast | Each change of state is told at once, in order (waiting, running, done), and no command shows as waiting for a free place while one is free; what it prints is told at most once a second; nothing more comes by itself afterwards |
| RN-07 | A chat deleted; a chat that came through the relay; a restart; Data controls › Reset | The record goes with the chat; a relay chat can't run commands and has none; a Host that starts again has none; Reset clears all of them |
| RN-08 | A command waiting for the person's card; a card denied; the Host's two places taken | Waiting (not running, no times); a denied card leaves nothing; a third command reads queued, has no start time, and runs when a place is free |
| RN-09 | Two chats running commands at once | Each has its own, with its own output |
| RN-10 | A command ends while the request goes on | The request's end is not told until it ends (null), then it is |
| RN-11 | The store on its own | A chat with a live command is not let go; a replaced request's command can't write into the new one; the request's end stops what still looks live and ignores one that is not the latest; a command that never ran leaves nothing and its screens are told; state changes at once, output once a second (also when the second ends while one waits); a chat taken away is not told of; each way of ending gives its state |
| RN-12 | The store counts what the request ran (decision 0113, the counts, 12-14) | The commands route's `total` is the number of commands the latest request ran or has running, beyond the twenty it holds (a command that never ran is taken off); 0 for a chat with no record; it starts again with the next request; and it is the figure the review card counts. **Written first and seen failing (`total` was undefined). Built and run 12-14** |
| RN-P1 | Mac 1280 English light: the card through every state, the sheet, Copy, Stop, leaving, a later request, a card denied | Copy, wording, quiet from five minutes (four is not), Open as a side panel with the card beside it, output followed to its end until the person scrolls up, Stop is the chat's own, the card leaves two minutes after the request ends, a later request does not bring it back, a denied card removes it |
| RN-P2 | Phone 390 Chinese dark: the same | Native copy, the sheet at the bottom with its grip, every control named, nothing wider than the screen |
| RN-P3 | Gate off; a Host that refuses the route (the relay) | No card and the route never asked; refused once and not asked again |
| RN-P4 | The first message of a chat that does not exist yet (the Main chat on a Host that has none) | The card is drawn for the commands of that first request without opening the page again (the card was bound to the placeholder number and never came) |
| RN-P5 | The Browser pill showing too | The card sits below it and both of their buttons can be pressed |
| RN-P6 | A command that failed while the request still works (the chat busy), then a success, then a failure the request ended on; English at 390 and Chinese dark | "Last command failed · exit 1" without red, in the colour of the line above it, while the request works; "Done · 2 commands" after a success; red "Failed · exit 2 · 3 commands" once the request ended on the failure; Chinese native; nothing wider than the screen (decision 0112 §3) |
| RN-P7 | The Run bar and its sheet for a request that ran more than twenty commands, with the review card on and off; English at 1280 and Chinese dark at 390 (decision 0113, the counts, 12-14) | On: the bar says the request's number ("Done · 23 commands") and the sheet lists the last twenty with "Showing the last 20 of 23 commands" above them; with twenty or fewer, no line; off: the bar says 20 and the sheet has no line; Chinese native; nothing wider than the screen; screenshots read from the viewer's side. **Also:** a Host that does not say `total` (an older one answering a page that was already open) leaves the bar saying what it holds and the sheet without the line; the line keeps its 16-point margin (the first screenshot showed it against the first command's name, because the dialog's own rule for paragraphs took the margin; found by looking, then pinned). **Written first and seen failing (the bar said 20 after 23 commands). Built and run 12-14** |
| RN-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with a real sandbox in a throw-away folder: send a message that runs a command | The card shows waiting for the person, then running with Stop and Open; the sheet shows the command and its output, refreshing; the end reads Done and the output is whole; Stop from the card ends a long one and reads Stopped |
| RN-S2 (manual, iPhone app) | The iPhone Simulator against an isolated Host with the gates on: the first request of a project (a probe that fails, then the start) | The card is quiet ("Last command failed", no red) while the agent goes on; one card in all; as in the browser |

## Changes packet CH (decision 0108; gate `OPENOX_RUN_CHANGES`, default off, needs `OPENOX_RUN_CARD`, macOS only)

What the agent changed in the shared git folders a chat's commands ran in, read when asked and kept nowhere: `GET /api/conversations/{id}/changes` (the files git lists, each with a word and counts) and `GET /api/conversations/{id}/changes/diff?folder=<share id>&path=…` (one file's unified diff), and on the Run card a "Changed N files" button that opens a Changes sheet. Git runs in the runner's sandbox with no write to the folder and no network, through the plumbing commands and the switches that keep a repository's own configuration from running anything; a path is accepted only if git's own listing has it, and it travels in the environment, never in the command text. The Host cases (`changes.test.ts`) run the real sandbox on a real repository; the page cases (`changes-page.test.ts`) drive the Host's own record of commands and read the real repository.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CH-01 | Gate off; on without the Run card; then everything on | Both routes 404 and no `runChanges` in the settings until everything is on; then they answer |
| CH-02 | A repository with one of each: modified, a staged change, a staged new file, deleted, a staged rename, untracked, staged and then changed again | Each row has the right word, the counts git gives, its path relative to the share, and a rename names its old path |
| CH-02b | A merge that stopped on a conflict | The file reads conflict |
| CH-02c | A new file staged beside the same file gone from the folder; a file added with intent-to-add | An add and a delete with their own counts, not a rename; the intent-to-add file is an add |
| CH-03 | A binary file, tracked or not | `binary` and no counts; its diff has no text |
| CH-04 | A folder that is no repository; a repository with no change; one with no commit yet | `git` false and nothing listed; `git` true and nothing listed; the files listed without counts |
| CH-04b | A repository inside the folder | One entry that ends with a slash, and no text to show for it |
| CH-05 | A command that ran in a folder inside the share | The whole repository's changes, relative to the share's root |
| CH-06 | A share that is a folder inside a repository | `git` false: the sandbox can't read the `.git` above it |
| CH-07 | More files than the bound | The bound are listed and `more` is exactly the rest |
| CH-07b | A listing too long to read whole | `partial`, and never half a name |
| CH-08 | A modified file's diff | What git prints for it, with its headers and three lines of context |
| CH-09 | An untracked file; a deleted one | All added under a `new file` header; all removed |
| CH-10 | A diff over the line bound; one over the byte bound | Cut at the bound and says so; a cut by size adds no newline |
| CH-11 | A path the listing does not have: an ignored file, `../outside`, an absolute path, a missing file, a folder, `.git` | 404 and nothing is read |
| CH-12 | Names with spaces, quotes, a new line, dashes (and a file called `-`, which `git diff --no-index` would read as the standard input), unicode, shell words, patterns and revision names, and a rename between two of them | Listed and diffable, tracked or not |
| CH-13 | A list and a diff with a stale index, and with the sandbox allowed to write (a test switch) | `.git/index` byte for byte the same and nothing made in the folder or `.git` |
| CH-14 | A repository whose own configuration and attributes name programs for fsmonitor, an external diff, a textconv and a pager | None runs |
| CH-14b | A `.git/commondir` that points at a copy of the git directory with a clean filter in its configuration (made outside the sandbox, which now refuses that write), an attribute that selects the filter, and a tracked file rewritten to the same size | The git directory is the folder's own: the filter does not run (a mark is never made) and the rewritten file is listed with its counts and its diff |
| CH-14c | A filter the person's own configuration defines (in `.git/config`), on a file whose working copy differs from what the filter turns it into | It runs in the sandbox, and the file is not listed as changed |
| CH-14d | `include.path` in the person's configuration pulls in a file of the project's (which the agent can write) that names a filter that hides a file rewritten to the same size and one that never answers | Neither runs (the settings are set to nothing in the environment, found by a reading that runs nothing, and only those whose origin is not `.git/config`): the file is listed with its counts and its diff, no mark is made, and the listing is not an error |
| CH-14e | The same included file names a filter with a byte that is not UTF-8 (a name an environment variable cannot carry), and in a second folder one with an accented UTF-8 name | The first folder is not read (`failed`, no files) and its filter never runs; the second is read, its filter switched off |
| CH-15 | The profile git runs under | Reads the share, writes the scratch folder and not the share (a real command under the same profile) |
| CH-15b | A stand-in for git that tries to write the share and to reach the network | Both fail |
| CH-16 | A git that never ends | The folder says `timedOut` at the bound and no process is left |
| CH-17 | Both routes over the relay | 403 |
| CH-18 | Ten reads at once; one after the reuse time; a share taken away | One git run; the later one sees what changed; not found |
| CH-19 | A share taken away and another folder shared under the same id | Not read for a chat that ran in the first (404, and no text of the new folder); a chat that runs in the new one reads it |
| CH-20 | A reading made while a command runs, the command writes a file and ends, a reading follows within the reuse time | The later reading sees the file; readings with nothing changed between them still share one run |
| CH-21 | Seven changes of state of commands, each followed by a reading, the first when none runs and the rest while one does (a slow stand-in for git) | Two readings in all: the one that ran and one that waited for it and was shared by the others |
| CH-22 | `OPENOX_CHANGES_COMMITTED` off, a repository in a subfolder with a commit made; and `OPENOX_RUN_CHANGES` off with it on | As 0108 left it: the share's root only (`git: false`), uncommitted only, no new field, the new query parameters ignored, no baseline read (no git run before the command); without the sheet there are no routes |
| CH-23 | Commands run with `cwd` in a repository inside the share, in a folder inside it, twice in one request, at the root of a share that is itself a repository, in both (each order), and in a folder with no repository on the way | One entry for each repository the commands ran in, in the order they first ran, named by the share and the path inside it (`inside`), paths relative to the repository; the same repository once; the root's repository only where the commands ran; no repository on the way is the share's root, `git: false` (decision 0111) |
| CH-24 | A request whose first command began in the repository, then work on a branch of its own: two commits (the second removes one file and renames another), then one more uncommitted edit; and a request of two commands that each commit | `branch`; `committed.commits` newest first with subject and short hash; `committed.files` the net change from where the request began with git's counts (modified, added, deleted, renamed with `from`); the edited file also in the uncommitted group; a command's own commit counts because the baseline was read before the first command ran, and it is not read again before the second |
| CH-25 | A file's diff for each scope, for a file in both groups, for a file only the other scope has, a path git did not list, an unknown scope, a repository the commands did not run in, `..`, an absolute path and a NUL; a renamed file's committed diff | Baseline against `HEAD` for `committed` (not the later edit), 0108's diff for `uncommitted` (the default); 404 for the rest; the rename says so |
| CH-26 | A repository with no commit when the request began, which then commits twice | The baseline is the empty tree: both commits are listed, every file is added, and a committed file's diff reads |
| CH-27 | An amend, then a `reset --hard` to before where the request began | No error: the amended commit as it is now; then no commits and the files that differ now (the one the request's start had, gone) |
| CH-28 | `.git` as a file; `.git` a link to another repository's git directory; a folder the command ran in swapped for a link to a repository outside the share | `git: false` with the folder's path, nothing of the other repository in the answer or readable by a diff, and no git process started for any of them |
| CH-29 | 25 commits, a commit of 400 files, a subject with a control character, a direction mark, a second line and a body, and one of 500 characters | 20 commits and `moreCommits` for the rest, 300 files and `more`; a subject is one line with the control character gone, the mark shown as `<U+202E>`, the body left out, cut at 200 characters with `…` |
| CH-29b | A committed file named `HEAD` and one named like the baseline's hash; the same where the repository had no commit and a file is named like the empty tree's hash | The committed group reads (no error): the commits, both files, and the diff of `HEAD` (every revision is followed by `--`, so a file name is never taken for one) |
| CH-30 | The next request in the same chat: its first command, a commit, a request that runs only at the root | The baseline is read again (no committed group until something is committed, then only that commit); a repository the request did not run in is not listed |
| CH-30b | A git that cannot say where HEAD is (a marker file in the repository's folder, outside the sandbox's hidden places), and a request of two commands in the repository; then the marker removed, a commit made and a read | One attempt to read the baseline for the two commands (the git runs are counted); no committed group afterwards and the diff of the committed scope not found: a baseline that could not be read is never taken for a hash |
| CH-30c | A git that waits 29.7 s when asked where HEAD is (the read's bound is 3 s); the request's command is `touch ran.txt`; Stop pressed as soon as that git is waiting | The waiting git ends within 1.5 s of Stop (not at the 3 s bound: Stop reaches the read through `mark`), the chat is free and `ran.txt` was never made |
| CH-31 | A read, a read after the reuse time with `HEAD` unchanged, then a commit and a read (git runs counted) | The log, the count and the two tree diffs are run once for each `HEAD`: the second read costs at least four processes less, and equals the third; a new commit costs the first read's again |
| CH-33 | A request whose commands ran at the share's root (not a repository) and in a repository inside it; the root alone; the root and a folder whose `.git` is a file; the root, a repository and such a folder; the root that is itself a repository, whose look timed out (git did not answer), beside a repository inside it | The repository alone in the first; the root's "not a repository" in the second; both entries in the third; the repository and the folder with the `.git` file, without the root, in the fourth; in the fifth the root stays, marked timed out (its Try again), beside the repository (decision 0112 §2) |
| CH-P1 | Mac 1280 English light: commands in a repository with changes, a clean one, none, the gate off | "Changed 3 files" while a command runs and after it ends, on the card and in the Commands sheet's header (it closes that sheet and opens this one); not drawn otherwise, and with the gate off the page never asks |
| CH-P2 | Mac 1280 English light, phone 390 Chinese dark: the sheet | Heading, "Uncommitted changes in {folder}", a row for each file with its word, path and counts; folders give way first so a short name stays whole and a long name is cut at its end inside the row; nothing wider than the screen; native copy |
| CH-P3 | A file's diff, both sizes | Added and removed lines differ from the context by colour and by + and −; header lines muted, but a removed `--` line and an added `++` line are changes; the "no newline" note is muted; a long line scrolls inside the diff, not the page; the heading is the file's name with its path on hover; Back returns to the list where it was; Copy puts the diff on the clipboard |
| CH-P4 | The states fed to the page | Empty, not a repository, error with Try again, "and N more files", the cut notice, the binary notice (at once when the list says binary, from the diff otherwise); a repository inside the folder is a row with a name ("lib/") and says there is nothing to preview; a diff the Host could not read says so, with Try again, and is not mistaken for an empty one; Try again by keyboard leaves the focus on the list (after the list's) or on Back (after the diff's), not on the page behind |
| CH-P5 | The sheet open while a command works | A file it changes shows within three seconds; the row a person has focused stays focused when the list is read again; an open tall diff refreshes without losing its place; once the command has ended the sheet stops asking |
| CH-P6 | Keyboard and names | Focus goes into the sheet, Escape closes it and gives the focus back; rows are buttons named "{path}, {word}, {n} added, {m} removed"; Back by keyboard puts the focus on the row that was open; nothing unnamed |
| CH-P7 | Output printed by a running command; commands asked, started, ended; mocked answers with files left out | The card reads the changes again when a command is asked for, starts or ends and not as it prints; counts the files left out; says "1 file"; the button goes when nothing is left |
| CH-P8 | The chat is left with the sheet open; a Host that refuses the route (the relay) | The sheet closes; refused once, no button and not asked again |
| CH-P9 | A diff that is slow to come, Back, another file opened that answers at once | The slow one, when it arrives, changes nothing: the heading, the text and Copy are the second file's |
| CH-P10 | The sheet open with nothing running; a command starts and ends and writes a file | The card's change of state makes the sheet read again, and the file is listed |
| CH-P11 | A command works, a diff that failed to open has Try again focused, and the next refresh reads it; a refresh answered after the person has gone to another file | The diff comes by itself, the focus is on Back and not on the page behind, and the late answer changes nothing |
| CH-P12 | Mac 1280 English light and a paired phone at 390 Chinese dark: the sheet for a project in a subfolder with two commits and one file edited after them | The path (`Project/clock`), the branch line, the Committed group (its heading with the count, the commit rows with subject and short hash, the files with their words and counts), the Not committed group; the card says "Changed 2 files" (a file in both groups once); native Chinese; nothing wider than the screen (screenshots read from the viewer's side) |
| CH-P13 | The card's button when everything is committed, and the same project without the gate | "Changed 2 files" and the sheet says nothing is uncommitted; without the gate the share's own folder is read, which is not a repository, and there is no button, as before |
| CH-P14 | A committed file's diff, Back, and the same file's uncommitted diff; a file only the commits have | Each row opens its own group's diff (the committed one has the committed lines only, the other the later edit only); Back returns to the row that was open; Copy is there |
| CH-P15 | The states fed to the page: detached `HEAD`, more commits than shown, history rewritten (no commits, files that differ), a committed group that could not be read, a folder that is not a repository | "Not on a branch"; the heading counts all the commits and "and 5 more commits" follows the listed ones; "Committed" without a count; the group says it could not be read and Try again reads again, keeping the focus on its button when it fails again; the folder is named and says it is not a repository |
| CH-S1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the real sandbox and a throw-away git folder: send a message that runs a command changing four files and, a while later, one of them again | The button shows while it runs; the list, a diff, Back to the same place; the open tall diff keeps its place when it refreshes; the binary file says so; light and dark |
| CH-S2 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with `OPENOX_CHANGES_COMMITTED` on and the real sandbox: a request that starts a project, writes files and commits | The card's button, the sheet with the path, the branch and the commit, a file's diff, Back; as in the browser |

## Review card packet RW (decision 0113; gate `OPENOX_REVIEW_CARD`, default off, needs `OPENOX_CHANGES_COMMITTED`, macOS only)

A request the person made that changed a git repository in a shared folder comes back as one card in the chat, built by the Host from git and its record of the commands, never sent to the model: the heading, the branch, commits, files and lines, what is not committed, and what ran. The person can open the changes from it at any time (`GET /api/conversations/{id}/review/{entry}/changes?range=request|branch` and `…/changes/diff`), and answer it once: Approve (a comment stays on the card), Request changes (a comment is required; the Host sends it to the chat as the person's message and a follow-up starts) or Skip (`POST /api/conversations/{id}/review/{entry}`). The setting "Ask me to review finished work" (on by default) turns the buttons into one quiet line. Host cases first (`review-card.test.ts`), then the page (`review-card-page.test.ts`), then the phone.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RW-01 | The gate off, and the gate on without `OPENOX_CHANGES_COMMITTED`: a request commits in a shared repository | No card; the transcript, the Run card and the notice are as before; the review routes answer as for any unknown route (404) |
| RW-02 | The gate on: a request commits twice and leaves one file uncommitted, then ends | One card after the agent's last message: outcome "completed", the branch, 2 commits, 3 files and the lines added and deleted by the commits, 1 file not committed, the commands run and none failed; the model's next turn does not contain it |
| RW-03 | The same request ending twice (a resume); a request that changed nothing; a request that ran no command at all (a question answered in words) after one that has a card; a schedule's run; a goal's task; a quiet run; a folder that is not a repository | One card in all, for the first; none for the others (a request with no command has nothing of its own to show, and its notice is the reply's) |
| RW-03c | Files that were uncommitted before the request (the person's own work, or an earlier request's): a request that only reads, one that adds a file, one that writes a file that was already uncommitted, one that deletes a tracked file the person had changed | No card for the first; the others count only the files they left or wrote ("1 file not committed"), judged from what git listed when the request's first command ran there and from the files' write times |
| RW-04 | A request stopped with changes; one that fails with changes; a finished one with a failed command | Outcomes "stopped" and "failed" with the right numbers; the commands show how many failed and the last one's state and exit code |
| RW-05 | The card after a Host restart, on a second paired device, and in the history after other requests | The same item in the same place, with its answer |
| RW-06 | The changes route five minutes after the end (the clock moved) and after a later request in the chat | The card's own request: its commits and files, not the later request's; the uncommitted files are read as they are now |
| RW-07 | Range "request" and range "the whole branch" after a second request on the same branch; on the default branch; a file of the first request's diff | "request" lists the commits since the card's baseline up to its head; "branch" lists every commit since the merge-base with the default branch; no "branch" range on the default branch; the first request's file diff opens in the branch range |
| RW-08 | Approve, with and without a comment; reloaded; again; from a second device | An answer "approved" with the time and the comment, on the card on both devices; a second answer is refused (409) and changes nothing; the agent gets no turn; the next finished request gets a card that asks again |
| RW-08c | Three answers to one card at the same moment (two devices, or a double press) | One is recorded (200) and the others are refused (409); what the card keeps is the recorded one; the agent gets no turn |
| RW-09 | Request changes with a comment, with none, and with comments on two files | A comment is required (400 without one); the chat gets the person's message ("About name, changes requested: …" with the file comments listed under it), a follow-up starts and the model receives that text; the answer "changes" is on the card; the follow-up gets a card of its own; a chat that is working refuses it (409) and the card says to try again when the agent has finished; nothing is lost |
| RW-09b | Request changes when the Host cannot send it (the chat's model is gone) | Refused before anything is recorded: the card stays open, no message is sent, and the same words can be sent when the Host can |
| RW-10 | The share removed, or another folder shared under its id; a folder, path or file that is not in the card; a file git did not list; an entry that is not a card; a chat the relay made | "This folder isn't shared any more" (404) for the first two; 404 for the rest; nothing outside the card's repositories is read; a chat the relay made has no card because it cannot run commands |
| RW-11 | The diff of a text file in a review sheet (a binary file and a long one go through the same code as 0108's and are covered by CH-P) | The header lines of git are not shown and one line says what is shown ("name · 1 change") |
| RW-12 | The notice a finished request sends, gate on and off | On: "name: 3 files changed, ready to review", opening the chat; off: the notice of today |
| RW-13 | The conversation list: a chat with an unanswered card, an approved one, one with changes requested, a skipped one, none | A review mark on the first only; it goes when the card is answered; no mark when asking is turned off |
| RW-13b | A chat branched from one that has a card waiting | The branch does not inherit the mark; its own cards and answers set and clear it |
| RW-14 | The card, the sheet's range switch, the answered states, and the empty and error states, at 1280 and 390, English and Chinese, light and dark | Nothing wider than the screen; plain native wording; screenshots read from the viewer's side |
| RW-14b | On a phone (390, touch) Request changes and Add a comment open their box | The box and the buttons under it are above the floating message box (the thing at the middle of each control is the control), without scrolling |
| RW-15 | Skip, then the changes route and the sheet on the same card | An answer "skipped" on the card, no message sent, no mark; the sheet still opens |
| RW-16 | The setting "Ask me to review finished work": the link on a card, the Permissions page, and the next request | The link turns it off, skips that card and says where it is turned on again; the Permissions page's Coding group shows the row (on by default, only with the gate); with it off the next request adds a card with the numbers and the way to the changes and no buttons, no mark, and the notice as before; turning it on again brings the buttons back on the next card; with the gate off there is no row and no card |
| RW-17 | Comments on a file in the sheet: add, edit, remove, reload the page, send | The comments are kept on this device across a reload and are listed in the message that Request changes sends; the card counts them; a removed comment is not sent; none carry over to another card |
| RW-17b | The same with the device's storage refusing the write (full or blocked) | The comment is kept in the page, shown, counted on the card and sent |
| RW-17c | A request that ran commands in two shares, each with a README.md at its root, and a comment on each | The comments are kept apart, the rows of both are marked, and the message names each file with its share ("Project/README.md", "Other/README.md") |
| RW-08d | A card whose "Don't ask me to review" cannot skip it; an answer the Host records while the page cannot read the chat again; a second press | The card is never left switched off; a second press is told "This was already answered." and the card then shows its answer |
| RW-16b | The Permissions page's Coding group in Chinese, on a paired phone, dark | The row reads "审阅完成的工作", with the note in Chinese |
| RW-18 | The relay: the review's changes and diff routes; Request changes sent through the relay and at home | The routes are refused through the relay (403), as 0103 and 0108 say of the others; the answers are allowed; Request changes through the relay makes the chat relay work (the follow-up's commands are refused, as for any relayed message) and one sent at home makes it the person's own again; Approve and Skip mark nothing |
| RW-19 | The Run bar and the card (decision 0113, the bar steps aside; found by the fifth real-model trial: for the two minutes the bar lingers after a request ends, it covers the card's heading and numbers on a phone). On a phone (390, touch): a request that ran a command and changed files, so it has a card; then a later request that changed nothing (no card), then one that is still running with the earlier card above; the card's "Ran N commands" line | The card's request has its bar stepped aside (hidden) as soon as the card is on the page; the later request with no card shows its bar, and the older card's Ran line is text again; one that still runs shows its bar with the older card unchanged; when that one ends with a card of its own the bar steps aside again and only the newest card's Ran line is a button; the Ran line is a button (named by its words, 44 points high on a phone) that opens the commands sheet with the request's command, and an older card's Ran line is plain text. **RW-19b:** with `OPENOX_REVIEW_CARD` off the bar stays beside a card the page does not show, and nothing opens the commands from a card. **RW-19c:** a quiet card (the person's setting is Allow) has no Ran line and the bar stays beside it. **Mutation runs (12):** the bar never stepping aside, stepping aside for any card (not its own request's), the order of the card and the request's end reversed, the Ran line not opening the commands, the gate ignored, the lines not drawn again when the held request changes (the page side and the bar side), a quiet card making the bar step aside, the whole card drawn again instead of its line, the sheet opened without asking the Host again, a line that outlived the commands not read again, and the fresh read not asking whether the commands are the card's are each caught. **RW-19d (found by the independent code review):** a card that is unanswered, with its note box open and words typed in it, when the next request asks its first command and the card's Ran line turns to text: the card element (marked), the open box and the typed words are all still there, and still there when the request ends. **RW-19e (the same review):** the Host drops a chat's commands without a word (`forget()` here; a restart or five newer chats in life) and the person taps the Ran line, which was a button: no Commands sheet opens and the line is text. Both were written first and seen failing |
| RW-20 | A failure on the way (decision 0113, 12-14): the review card's Ran line for a request whose last command worked, failed or was stopped, and for one where nothing failed; English at 1280 and Chinese dark at 390 | Last command worked: "Ran 4 commands · 2 failed along the way" ("运行了 4 条命令 · 中途失败 2 条") with the Last line quiet; last failed: "· 2 failed" with the Last line red; last stopped: "· 1 failed", no red; none failed: "all worked". **Written first and seen failing ("2 failed" on the first card). Built and run 12-14. Mutation runs (18 for RN-12, RN-P7 and RW-20 together, each caught):** the total taken from what the Host holds, a chat with no record saying 1, the bar ignoring the gate, never using the number or with no fallback for a Host that does not say, the line shown when nothing was left out or never shown, its two numbers swapped, the page not telling the bar the gate, the dialog's paragraph rule taking the line's margin, the line's Chinese words, and the card saying "along the way" for any failure, with the test inverted, never, when nothing failed, when the last command was stopped, and the plain count in place of the words in either language. **Independent code review (12-14): no defect in the code or the style; one finding, a plan row that claimed the Ran line still opens the commands (unchanged shared code, covered by RW-19), taken out of the row** |
| RW-J1 | The whole journey from a paired phone with a scripted agent and real commands: request, card, Review, Approve, a second request, Request changes with a comment, the follow-up, a second card, the first request's commits through "The whole branch" | One test passes |
| RW-S1 (manual, iPhone app) | The iPhone Simulator against an isolated Host with the gates on: RW-J1 | As in the browser; the card is found again after the app is relaunched into the chat. **Run twice on 12-12 (13:10 and 16:25 PT):** the first run, on the code before the independent review's fixes, passed and found the box for words covering its buttons; the second, on the final code (`2002d30b`), saw that fixed (the box and "Send to the agent" and "Cancel" open above the floating message box), the card arrive by itself, Request changes send "About clock, changes requested: …" and the follow-up get its own card, the sheet, and Approve |

## Asking packet AQ (decision 0113 §3 and §4; gate `OPENOX_CODING_ASK`, default off, needs `OPENOX_CODING_WORK`; the Host cases are macOS only)

What the agent is told about asking and about what a person can rely on, and what that sits beside: the waiting card of `ox.user.choose` (0074, 0076) in a coding chat, and the review card of RW. New code: the guidance, and the question card made for a phone (long labels wrap inside their buttons and every button is 44 points high). The waiting card itself exists, so its cases here are about how it meets the commands and the review card of one request. With the gate off the text the model is sent and the question card are today's. The Host cases are in `coding-ask.test.ts` (AQ-01) and `review-card.test.ts` (AQ-02 to AQ-05), the page case in `review-card-page.test.ts` (AQ-06).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| AQ-01 | The text the model is sent, and the settings the page reads, with the gate off, with it on but without `OPENOX_CODING_WORK`, and with both on | Off, and on without coding work: today's text with none of the new sentences (the folders line is pinned), and no `codingAsk` among the features. On: the text is today's plus the guidance of 0113 §3 and §4 after it (decide what the request and the project already settle; ask only when the choice changes the work a lot and cannot be inferred; recommend first and say why in a line; one thing at a time; a plan first for large or unclear work with "Go ahead" and "Change the plan", and on "Change the plan" ask what to change and write no code until "Go ahead"; a value asked with the likely answers as the options; something only the person can do or give on their Mac asked with "I've done it" and "Skip", checked afterwards, and planned around if skipped; never a password, key or one-time code in a question; tests that fail the run; say what was and was not checked; the result of the tests given in one sentence and their output not pasted (the sixth trial's finding L2); a new project in its own folder inside the share, no scratch, test or screenshot files at the share's root, and a shared folder that is itself the project worked on where it is; no claim of a picture no tool saved; do not open the person's apps to try a page), and `codingAsk` is a feature |
| AQ-02 | In a coding chat the agent commits, then asks a question (`ox.user.choose`: a recommended option first and one more) and the person has not answered | The chat is working and shows the question with its options and room for words; there is no review card yet, because the request has not ended |
| AQ-03 | The person taps an option; the agent commits again and the request ends. Then, in another request in the same chat, the person types their own words | The agent receives the label, then the words, exactly as given; the same request goes on; one review card follows the last message and counts the commits and the commands from before and after the question (2 and 2, then 1 and 1) |
| AQ-04 | A need: the agent asks "Please install Node 20 on your Mac, then tell me." with the options "I've done it" and "Skip"; the person taps each in turn, in two requests | The agent receives "I've done it", then "Skip", as written; each request ends with its review card |
| AQ-05 | A question waits and the Host restarts | The question is not left answering nothing: the chat is free, an answer sent late is refused plainly (400, "This request is no longer waiting for an answer"), and the cards of earlier requests are as they were. **Known gap, not pinned:** the request the restart cut short gets no review card (its commits can be reviewed from the next card's "The whole branch") |
| AQ-06 | The question card in a coding chat on a paired phone, with the Run card above it and the floating message box, at 390 in English (light) and Chinese (dark) and at 320 in English: a question of several lines with an unbreakable word of 56 characters, four options of up to 80 characters (the schema's limit) one of them holding that word, and the custom answer | Nothing is wider than the screen and the chat's own scroller does not scroll sideways; the labels and the question wrap inside the card and the buttons; each button and the custom field are at least 44 points high, named, not clipped and on top at their middle once scrolled into view; the question is not under the Run card or the message box when brought into view; a tap on the option with the unbreakable word answers, the card then reads "Answered: …" with nothing wider than the card (at 390 and at 320) and the review card follows. Screenshots read from the viewer's side. **Seen and left:** at 320 the first two lines of a very tall question are under the Run card until the person scrolls a little. **Found:** with the gate off the card is today's (36 points high, labels and question not wrapping, so that at 390 they and the custom answer's Submit run past the screen's right edge); the fix is only with the gate on. **Found by the independent review:** the answered line had no wrapping either, so a long unbreakable answer pushed the chat's scroller sideways, which no page-width check sees |
| AQ-06b | A question with the gate off; an approval card before a command (a different card, `pending-approval`) with the gate on | The question card has no `roomy` class and its buttons are 36 points high, as today; the approval card has no `roomy` class and its buttons stay 36 points high. Seen on a phone at 390 and 320 and in Chinese, and left as it is: the approval card fits, its command wraps and is cut with an ellipsis (the whole command is behind its (i) button), and its four choices take two rows |
| AQ-S1 (manual, iPhone app) | The iPhone Simulator against an isolated Host with the gates on and a scripted agent that asks where to keep the times (four options of up to 80 characters, one holding a 56-character unbreakable word): tap the first option | **Run 12-12 at 16:25 PT on `2002d30b`, passed:** the question and the labels wrap inside the card, "Waiting for you" shows in the header, a tap answers, the card keeps "Answered: …", the same request commits and ends, and a review card (1 commit, +1 −0) follows; Review changes opens the sheet; Approve gives "Approved · time". **Seen and left:** the custom answer's row sits a little under the floating message box until the person scrolls; the Run card floats over the top of the chat (0103). **Not seen:** Chinese and dark on the Simulator (the browser tests cover both at 390), relaunch, a physical iPhone |
| AQ-R1 (manual, real model) | An unclear request and a clear one on his Host, with the gate on | Evidence only: whether it asks once with a recommendation and does not ask what it can decide; whether its test fails the run; whether it claims a picture that was not captured |

## Capture packet CAP (decision 0113 §5; gate `OPENOX_CODE_CAPTURE`, default off, needs `OPENOX_CODING_WORK`; the card cases are macOS only)

The agent takes a real picture of a page it wrote (`ox.code.capture`): the Host's own headless Chromium loads the page from a made-up origin, `http://capture.invalid`, which the Host answers itself from the page's own folder (no `file:` address, no server, nothing on the person's screen), offline, under a content policy and with every connection the browser opens by itself held (TCP to a proxy that is not there, no WebRTC datagrams, no host name looked up), and the PNG is saved in the chat's folder. The Host marks the picture outside the share and the chat (where it is, its SHA-256, the request that took it, the page, the time, the commit and how many problems it saw while taking it), and a finished request's review card shows the pictures that are still as saved, as "Seen working". Nothing is asked: the page is the person's own work, in a folder they shared. Not in a chat from a schedule, a goal, a discovery run or the relay. The marks are Data controls content (exported with the rest, cleared by Reset).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CAP-01 | `typeof ox.code.capture`, with the gate off, with it on but without `OPENOX_CODING_WORK`, and with both on | `undefined`, `undefined`, `function` |
| CAP-02 | A page with a style file and a script beside it, in a folder shared read-only; then the same at 800 by 400; then a tall page taken whole (1500 and 9000 CSS pixels) and without `fullPage` | A PNG in `conversations/<chat>/capture-<name>-<time>.png`, 780 by 1688 (twice the 390 by 844 asked for) and 1600 by 800; the text the page shows (the script ran and the style loaded); the repository's short commit; a share that is only read is enough; a tall page with `fullPage` is as tall as the page (1500, so 780 by 3000) and no taller than 6000 (so 780 by 12000), and without it the screen's 844 |
| CAP-03 | Steps: fill two fields, click, wait for a text, wait 50 ms, and click something that is not there | The picture shows what the steps did ("$120.00"); each step says whether it worked; the one that could not be done says why, and the picture is still taken |
| CAP-04 | Paths above the page's folder (`../`, `clock/../../`), absolute, not HTML, hidden, a link to a file outside, a missing file, a folder that is not shared; then a page that fetches `http://127.0.0.1:<port>` (a local server counts every hit), loads an image from it, frames `file:///etc/hosts`, fetches `../secret.txt`, `/..%2fsecret.txt`, `.env` and a link inside its folder to a secret, opens a WebSocket and a worker made from a blob, opens a window, and navigates away | Each path is refused (`invalid_argument`; `permission_denied` for a link; `not_found`). The page reaches none of it and the local server is never hit; the secret, the hidden file and the climbed file are not in the picture's text; the notes say what was refused, and the navigation's refusal is the Host's own (`net::ERR_BLOCKED_BY_CLIENT`). **Layers (mutation runs of 12-12):** the Host's refusal of every address but the page's own is proved on its own (a build that lets an address through is caught, and so is one that has lost all three guards); the browser's offline mode and the page's content policy are layers behind it, and a build that loses either or both is not caught, because the refusal still stops the request. Chromium also refuses a request from this origin to a loopback address (seen; probably Private Network Access), which is not relied on. What the page's script and the Host's routing cannot see (the browser's own connections) is CAP-04b |
| CAP-04b | A listener for connections and one for datagrams on loopback and on this computer's own network address (when it has one); a page that preconnects, prefetches and prerenders links to them, has speculation rules, a frame, a ping, a beacon, an event stream, a window, and a WebRTC peer with a STUN server and a TURN server over TCP and UDP at each, waiting three seconds; and four pages that redirect with a `meta` tag, submit a form, follow a link and click a download link to loopback | The page's script ran to its end (the first page says so); the capture succeeds each time and **no connection and no datagram reaches either listener**. **Found by the review and by an experiment outside the suite (12-12), then fixed:** with the browser online and no proxy a WebRTC server is asked over UDP and TCP, and a preconnected link opens a connection; a dead proxy for everything (`http://127.0.0.1:1`, the loopback and the network addresses too) stops the TCP, and the WebRTC policy `disable_non_proxied_udp` stops the UDP. **Layers (mutation runs):** the dead proxy alone is caught (every probe that opens a connection reaches the listener without it, with the browser online or offline); the WebRTC policy is caught when the browser is online and not when it is offline, because offline mode also stops WebRTC's datagrams in this Chromium; the browser being offline alone, and the explicit `<-loopback>` that Playwright adds by itself for a proxied Chromium, are not caught (redundant layers). The extra flag `--force-webrtc-ip-handling-policy` changed nothing in these runs and was left out, as in the Host's own browser (`browser/manager.ts`). The datagram check needs a network address on this computer; without one only loopback is listened to |
| CAP-04c | A page file or a file it names that the Host may not open (mode 000); a script that is a second name (a hard link) for a file outside the folder; a page that is a hard link; a page larger than 2 MB; a page named `a#b.html` with scripts `s#1.js` and `what?.js`; `Clock/index.html` and `clock/INDEX.html` for a folder `clock` and a page `index.html` | An unreadable script is missing to the page (`not found: /app.js`) and the capture goes on; an unreadable page is `permission_denied` and keeps no mark; a hard-linked script is not served and a hard-linked page is `invalid_argument`; a page too large to serve is `operation_failed` and keeps no mark; a name with `#` or `?` loads (each part of the address is encoded); a path in other capitals is `not_found` on a disk that ignores case and on one that does not; the next capture is as before. **Mutation runs:** the second-name check in the asset read (both looks), the page's own second-name check, the capital-letters check, the 2 MB limit, the encoding of each part of the address and the check that the page itself came back with 200 are each caught. Not pinned: a name swapped for a link between the look and the read (the window cannot be hit on purpose; the read opens without following a link, checks that it is the same file and looks again afterwards) |
| CAP-04d | A chat that came through the relay asks for a picture; a chat at home does | `unavailable` with no browser started for the first; a picture for the second |
| CAP-04e | A page puts a host name in a WebRTC server (`turn:localhost:3478?transport=tcp`: a name that needs no network to resolve), run in a process of its own with `DEBUG=pw:browser` so that the browser's own lines can be read | The page's script ran; **the browser says it did not resolve the name** (`Failed to resolve address for localhost., errorcode: -105`): its resolver rule (`--host-resolver-rules=MAP * ^NOTFOUND , EXCLUDE 127.0.0.1`) is in force. **Found by the security review of the fixes (12-13), then fixed:** the browser looks a name up with its own resolver, outside the proxy and the Host's routing (and the page's policy, and the browser being offline, in this Chromium), so a page could carry data out in names (`<data>.attacker.example`) with nothing asked; the review saw the browser try the name in its log, and an experiment here shows `localhost` resolving silently without the rule and refused with it. Neither a listener nor the browser's NetLog can see such a lookup, so the case reads the browser's own line. **Mutation run:** the rule left out is caught. **Corrected by the security review of decision 0116 (12-13):** the rule was first written with `~NOTFOUND`, which this Chromium does not know as the answer "not found", so a name under `.local` was handed to multicast DNS and sent out in UDP on the local network (the browser logs nothing of it); the token is `^NOTFOUND`, and RO-02 now puts `x.local` and `y.local` in TURN servers (over TCP and TLS) beside `localhost`, which the old token failed. It depends on the wording of Chromium's line (the launch arguments are in `vm/offline-browser.ts` since decision 0116, shared with `ox.fs.convert`'s browser) |
| CAP-04f | A page whose script, once it has loaded, navigates to a scheme that no program registers (`ox-test-scheme:probe`), and asks the page, a frame and a window for `speechSynthesis`; one capture in a process of its own with `DEBUG=pw:browser` | **Found by the security review of decision 0116 (12-13), then fixed:** a browser lets one navigation to another program's scheme start that program without a user gesture, once per browser process, so a page's script could have started a mail, calendar or shortcut program on his Mac (`mailto:` was seen starting its handler); the Host spends that one first in a throwaway context (`holdExternalLaunches`). The picture's notes say `the page logged: Not allowed to launch 'ox-test-scheme:probe' because a user gesture is required.`, and not `Failed to launch` (the browser would have tried); the page's text says speech is in none of the three and that its attempt to listen was refused (the speech API is off, so `speechSynthesis` and `webkitSpeechRecognition` are gone: a page could make the Mac speak outside the muted browser; the unprefixed `SpeechRecognition` stays defined in this Chromium, but `start()` ends in `not-allowed` because a page is never granted the microphone); on macOS the browser's launch line has no `--no-sandbox`. **Mutation run:** each of the three left out is caught, and so is a context that grants the microphone (CAP-04g and the click are below) |
| CAP-04g | A page with a button whose handler sets a timer that navigates to a scheme no program registers six seconds later (the click's own five seconds of gesture are over by then); a click step on the button, then seven seconds of waits; one capture in a process of its own | **Found by the code review of the fixes to decision 0116 (12-13), confirmed against Chromium's source by the security review:** the browser's free launch of another program is not once per process but comes back after each real user gesture (mouse-down, key-down, touch), so a click step handed the page another one and a later script navigation would have started the program. The Host spends it again after each click step (`holdExternalLaunches` in `capturePage`); the notes say `Not allowed to launch 'ox-test-scheme:later' because a user gesture is required` and not `Failed to launch`. A `fill`, a wait and a wait for text do not bring it back. **Not covered, and open:** a launch inside the click's own gesture (the page's handler for the click, for about five seconds) is the agent's click. **Seen failing first.** **Mutation run:** the spend after the click left out is caught |
| CAP-04h | A page that makes a 200 MB blob and opens twelve windows that each download it (the person's Downloads folder is read for the browser's hidden temp files before and after); one capture in a process of its own; macOS only | Nothing is left in the folder and the picture is taken in under 15 seconds. A pin: it passes with the browser's own handling alone on this Mac in every run (capture closes each extra window at once), so it was **not seen failing**; the security review saw leftovers and a thirty second stall in capture that could not be reproduced here. The shared `holdDownloads` (every download cancelled as it begins, the windows closed and the cancels waited for before the browser closes) is used by capture too, as defence in depth, and its use is pinned by CAP-04i; the render case RO-08 is where it was seen failing first |
| CAP-04i | A page whose script clicks a download link to a 1 MB blob; one capture in a process of its own | The page ran, and the picture's notes say `a download was cancelled` (as they say `a new window was closed` or `a dialog was dismissed`): the agent is told that the page tried to download and nothing was kept. **Seen failing first** (no note). **Mutation run:** the helper not used by the capture, and not telling of a download, are caught |
| CAP-05 | A page that loops forever (limit shortened to 4 s); a page that loads and hangs 150 ms later (steps and the picture wait on it); 13 steps; a width of 5000; a height of 9000; two captures at once and four at once in one chat; four chats at once | Each hang is stopped as `timed_out` within the limit with its browser closed and the Host goes on; the three schema refusals; the pictures of one chat take their turn in the chat's own turn (as a command does), so all of two and all of four are taken, one after the other; across chats there is one at a time and one waiting, so of four chats at once two succeed and two are told `busy`; a later capture works and no browser is left open. **Mutation runs:** the browser count not given back, no turn in the chat (the Host's line across chats remains) and the limit's timer gone (a page that hangs after it loads is never ended: the case times out) are each caught |
| CAP-05b | A page that hangs after it loads holds the browser (limit 20 s) and another chat's capture waits behind it; Stop the one that waits, then Stop the one that runs; then a capture | Stop of the one that waits frees its chat in seconds and the one in front goes on; Stop of the one that runs closes its browser long before the limit; **no browser is started for the one that was waiting** (the Host counts the browsers it starts) and none is left open; the stopped requests keep no picture and no mark; the next capture takes its turn and is taken. **Mutation runs:** no check at the start of a capture that waited its turn is caught; neither that nor the check before the picture is saved is caught; the browser not closed when the request stops is caught. **Not pinned:** the check before the picture is saved, on its own (a Stop that lands between the page and the save cannot be timed; the start check and the running page's abort cover the cases that can) |
| CAP-06 | The mark of a picture the function saved; the agent draws a file of its own in the chat's folder; the saved picture is written over | `captures.json` is beside the Host's state, mode 0600, and carries the request; only the saved picture has a mark and only while its bytes are as saved; another request's picture and another chat's are not found; the commit is the repository's |
| CAP-06b | 505 marks; a file that is not the marks; a request with more than four; a file that is gone or changed | The last 500 are kept; a file that is not the marks is no marks and the next picture starts it again; a request is given four at most, newest first, passing over a file that is gone or changed |
| CAP-06c | A capture, then Data controls › Reset (found by the code review: a Host that had taken a picture refused Reset with 409, because `captures.json` was a file the inventory did not know); the module's Reset hook run a second time with the hash Reset was confirmed with (recovery runs every module's hook again when a Reset was interrupted or a later step failed: found by the second code review, which showed that a Reset with marks could never finish); then a capture after it | Reset completes (200) and the marks are cleared (`[]`); the second run finds them cleared and is the same Reset (it threw "An original content owner changed after Reset confirmation" and left the Host's content phase failed on every start); the snapshot Data controls exports and confirms against holds the marks file while there are marks; a picture taken after Reset is marked as before. **Mutation runs:** the file left out of Data controls' list (Reset refused), the module not giving the marks to Data controls (they stay after Reset) and the marks not counted as empty on the second run are each caught |
| CAP-07 | A card with three real pictures of a clock page (two phone-sized, one wide, the wide one taken with two problems) on the Mac at 1280 (English, light) and a paired phone at 390 (Chinese, dark): the row, a tap, then a picture written over | "Seen working" with "Taken on your computer, from the page itself", between what ran and "Review changes"; each picture is a button named by its page, time and commit; the one taken with trouble wears a mark on its own top corner (inside it, so that it is never cut off at the card's edge), and its name and the sheet's line end with "2 problems noted" ("有 2 处异常"); on the phone the three share one row and are at least 44 points high; a tap opens the picture in a sheet with the page, the time and the commit, which asks the Host again (a picture written over while the page is open is not shown); after a reload a picture the Host can no longer show says so in its place, without saying why ("Can't show this picture now. It may have changed since it was taken."), and the others show; nothing is wider than the screen and no control is unnamed |
| CAP-08 | A request that commits and takes two pictures; the card; each picture's route; the relay; the gate off | The card lists them oldest first, each with the page, the time and the commit and without where the file is or its hash; each is served as the file that was saved (`image/png`, `no-store`, `nosniff`, 780 by 1688 and 1600 by 800); a picture that is not on the card, a number that is not one (`-1`, `01`, `1.5`, `x`), a card that is not there and another chat are not found (404); **the relay does not refuse the picture route** (the pictures are the person's own files in the chat's folder, which the relay serves already) while it still refuses the card's changes (403); with the gate off the Host keeps no marks and the card has no pictures |
| CAP-08b | A picture written over inside the request, and another after the card was made | The first is left off the card; the second is no longer served (404) though the card still lists it, and the card's other picture is |
| CAP-08c | Five pictures in one request; a later request that takes none; a quiet card (the permission Allow) | The card lists the last four; the later request's card lists none of the earlier request's; a quiet card lists and serves none |
| CAP-08d | A card in another chat that names this chat's picture; a forged card that names a file of this chat larger than a picture; one that names a small file of this chat | The first and the second serve nothing (404); the third serves its file |
| CAP-08e | A request whose two pictures were taken one clean and one with two problems (a file the page could not load and an error it logged); a chat branched from it | The card says nothing of problems for the clean one and `problems: 2` for the other (the count is kept with the mark and comes from the Host's own watch on the page, not from the agent); the copy of the card in the branch lists no picture (they are the first chat's, and are not served to the branch). **Mutation runs:** the count left out in the mark, in the Host's list and in the card's builder, and the branch's filter, are each caught |
| CAP-09 | The text the model is sent, with the gate off, with it on but without `OPENOX_CODING_WORK`, with both on (with the review card on and off), and with `OPENOX_CODING_ASK` too | Off, and on without coding work: today's text, with none of the new paragraph. On: today's text plus one paragraph after it (the sentence the asking guidance adds, when it is on, comes first): take the picture with `ox.code.capture`, it runs the page offline from its own folder, it returns the text the page shows and what it refused, the person sees the picture on the card as "Seen working" (**only when the review card is on**), take it after the last change, judge the page by the text (a picture shows how a page looks, not that it works), **a picture that `ox.code.capture` did not save is not a screenshot of the page running, whatever else can be rendered or drawn: do not call it one or commit it as one** (the trial of 12-12 found a rendered picture committed and called a screenshot), and never describe a picture that was not taken. **Mutation runs:** the card promised with or without one, the Host always saying the card is on, the guidance following the wrong gate, each of the two new sentences left out, and the order with the asking guidance, are each caught |
| CAP-S1 (manual, iPhone app) | The iPhone Simulator against an isolated Host with a scripted agent that writes a small clock page with real commands, takes two real pictures of it (as it opens, and after a click on "Clock in") and ends; then the card, a tap on a picture, Request changes, the follow-up's card | **Run 12-13 at 01:37 to 01:40 PT on `8ec14e7b`, passed:** the review card came by itself with "Seen working" and "Taken on your computer, from the page itself" and two pictures of the page, the second showing "Clocked in 01:38:46"; a tap opened a sheet with "index.html", "1:38 AM · b1465b5" and the picture at full size, legible; the follow-up's card showed a third picture with the date line. **Seen and left:** the Run card floats over the top of the chat (0103) and covers the card's heading once the chat has scrolled to it; the thumbnails are small (at most 168 by 128). **Not seen:** a picture taken with trouble, Chinese and dark on the Simulator, a physical iPhone, the Mac app |
| CAP-R1 (manual, real model) | The tip calculator request again, on his Host with both gates on, from the iPhone Simulator, in plain words and without naming a tool | **Run 12-13 at 09:40 to 09:50 PT on `bda701ca`, passed (one request, one model, not a rate):** the model took two pictures with `ox.code.capture` (4 and 5 steps, none refused) and used no screen (no line of the Host's `computer` category), the card's "Seen working" showed one picture for each request and a tap opened it full size with the file, the time and the commit, and each picture matched what the model said (a bill of $80.00 at 20% for two: $16.00, $96.00, $48.00 each; $50.00 at 15% for three, rounded up: $20.00 each). **Seen:** the Run bar covers the card's heading while the chat is scrolled to it, and a lone picture is as small as one of several (both open questions in the business repo's 0113). Evidence in `openox-business` `notes/2026-12-13-real-model-trial-5-capture-and-carry.md` |

## Approval carried packet AC (decision 0114; gate `OPENOX_REVIEW_CARRY`, default off, needs `OPENOX_REVIEW_CARD`; the cases are macOS only)

What the person approved "for this task" to run commands (`ox.code.run`) carries to the follow-up that Request changes on **that request's** review card starts, and to nothing else (found by the fourth real-model trial: the follow-up asked for `git status` again and the phone waited five minutes). The Host keeps the approval in memory, for the chat's latest request that was approved for the task, for two hours (`OX_TEST_CARRY_TTL_MS` shortens it for a test). The cases are in `review-card.test.ts`, with the command permission set to Ask (the world of the other cases allows it).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| AC-01 | A request that commits asks to run its command; the person answers "Approve for this task"; its review card arrives; Request changes with a comment; the follow-up commits again; Request changes on the follow-up's card; a third commit | The first request asked once with the four choices; **the follow-up and the third request ask nothing** (a question that comes up fails the case at once); each ends with its own review card (1 commit each); the first card reads "Changes requested" |
| AC-02 | The same, with the gate off; then with the gate on but the follow-up typed as a message in the same chat | Both ask again, with "Approve for this task" among the choices; each goes on when approved |
| AC-03 | Approved once (not for the task) then Request changes; an older card, after a later request of the chat was approved once and after one that was approved for the task too; a card answered after the carry's lifetime (0.3 s here) | Each asks again. **Mutation runs (9):** the approval never carried, the request of the card not checked, no lapse, a later request that was not approved for the task leaving the earlier one in place, a request approved once kept as approved for the task, any later message of the person's getting the approval, the follow-up not sent under the request id the approval was handed to, and the gate ignored everywhere are each caught; **one survived by design:** the gate ignored in the carry only (the route's own check of the gate still holds) |
| AC-04 | A request approved "for this task" and its card; then the person changes a rule in Settings (the command permission set to Ask, hoping to take the approval back); then Request changes on the card (found by the second code review: `publish()` clears the grants of the tasks that are running, but not the approval kept for a follow-up) | The follow-up asks again. **Mutation run:** the kept approval not cleared with a change of rule is caught |
| AC-S1 (manual, iPhone app) | The same Simulator run: the command permission at Ask, `OPENOX_REVIEW_CARRY` on; the first command asks; "Approve for this task"; the review card; Request changes with "Show today's date as well"; Approve | **Run 12-13 at 01:37 to 01:40 PT on `8ec14e7b`, passed:** one approval card in all; the follow-up ran its two commands and ended with no card (the Run card read "Done · 2 commands"), then its own review card; Approve gave "Approved · 1:40 AM". A person's whole part: one tap on the question, reading, one sentence |
| AC-R1 (manual, real model) | The same real-model run: the one approval card answered "Approve for this task", then Request changes with a typed sentence ("Please add a Round up option that rounds each share up to a whole dollar, and show me a new screenshot.") | **Run 12-13 at 09:45 PT on `bda701ca`, passed:** the Host logged "review changes carries the approval"; the follow-up ran 5 commands and a capture with **no card** (one approval card in the whole chat, one `confirm` block in the transcript) in 1 min 44 s; its own review card came back with a new picture; Approve gave "Approved · 9:48 AM" |
| LR-R1 (manual, real model) | **The sixth trial (12-14, 10:09 to 10:26 PT; [the note](../../notes/2026-12-14-real-model-trial-6-long-run.md)).** His Host and his real model, from a throwaway iPhone Simulator paired by a one-time invitation: a request in plain words to change an existing repository (`notes-app`, on `main`, with tests; four features, each tested and committed); a message sent from the phone while it works; the cards at the end; Approve; Keep on main; Request changes with a long sentence. A new chat with recall off | **Run, evidence only (one run, not a rate).** (1) The Run bar said "Done · 21 commands" and the card "Ran 21 commands" (0113's counts; the sheet's line not seen: the next request had replaced the commands). (2) **The model made a branch of its own** (`ox/notes-features`) with no nudge; `main` untouched until Keep: the branch nudge was not needed. (3) The message sent while it worked showed as a bubble "Waiting for OpenOx to finish" with Cancel and started by itself: understood; **cost: a wait of 3 min 8 s** for a one-line change. (4) **Three approval cards for three requests in one chat** (`git status`, `npm test`, `git clean -f`), each "Approve for this task": the queued message asked again, and Request changes from the older card did not carry (finding L1, recorded in 0114 with a recommendation; both are the design's own cases, pinned by AC-02 and AC-03: the cost of the design in a long chat, not a fault). (5) Three review cards (21, 3 and 12 commands; 9 commits, 9 pictures), the pictures the real page, Keep's panel exact, `main` moved `243bc75` to `d71c50c` by fast-forward, working tree clean. (6) A card 31 s after the request, a command about every 3 s, no dead air. (7) **No `computer` line in the Host's log, no other chat touched.** Small: the final message pasted the test output (a block that catches the page's swipe). Not seen: a physical iPhone, the Mac app, a run beyond five minutes, Stop during a long run |

## Keep packet KP and RK (decision 0115; gate `OPENOX_REVIEW_KEEP`, default off, needs `OPENOX_REVIEW_CARD`; the Host cases are macOS only)

An approved review card offers **Keep on main**: the card's "Keep on main" opens a panel that says what will move, and a second tap moves the repository's `main` (else `master`) up to the card's last commit, as a fast-forward and nothing else (`git update-ref` with the old value, in the sandbox, with the hook directory set to nowhere, the commit graph and replacement objects off, and every ref and hash in the environment). The Host cases are in `review-card.test.ts` (real git, a real sandbox); the page cases are in `review-card-page.test.ts`.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| KP-01 | The gate off; on without the review card; on; the settings' features; the relay's list | No route and no `reviewKeep` feature unless both gates are on; the relay refuses the plan and the move (403) |
| KP-02 | A project like the agent starts (`main` at the start, `ox/clock` with two commits, a file the person left uncommitted), the card unanswered, approved with a comment; the plan; Keep | Before approval the plan and the tap are refused (409 `keep_not_approved`). The plan names `main`, the branch, where `main` stands and where it will, the commits and "2 files, +2 −0", and changes nothing. Keep moves `main` to the card's last commit and nothing else: the checked-out branch, the files, the index and the person's uncommitted file are as they were, the branch stays, the reflog of `main` says OpenOx. The card then shows kept (from history) and still the approval and its note; a second plan or tap is refused (409 `keep_kept`) |
| KP-03 | A card that was skipped; a quiet one; the work committed on `main` itself; a request that left a file and committed nothing; HEAD detached; one card for two repositories | Each refused with its own code (`keep_not_approved`, `keep_quiet`, `keep_on_main`, `keep_nothing`, `keep_no_branch`, `keep_several`), the plan saying the same as a blocked state with a sentence; no `main` moves |
| KP-04 | From a ready card: `main` checked out in the folder; `main` with a commit of its own; `main` checked out in another worktree; the work put on `main` by hand; the branch amended after the card; `main` a symbolic reference; `main` renamed away; renamed to `master` | `checked_out`, `main_moved`, `checked_out`, `already`, `branch_gone`, `no_main`, `no_main`; each moves nothing and the plan is ready again when the state is; with only `master` the plan and Keep are for `master` |
| KP-05 | `main` moved up (still behind the work) between the plan and the tap; a tap that says nothing of where `main` stood, a name, a path, a number, a hash with something after it; two taps at once | The first is refused (409 `keep_changed`) and `main` stays where it was moved; the others are 400; of the two taps one moves `main` and the other is refused (409 `keep_kept`) |
| KP-06 | A hook in `.git/hooks`; a hook directory named in `.git/config`; a replacement that grafts `main`'s own commit under the work (git, asked the ordinary way, then says `main` is behind the work); a branch called `ox/a$(touch${IFS}pwned)b` | No hook runs (the marker file is not made); the replacement is not believed (`main_moved`, `main` stays); the branch name is a name: the plan and Keep work and nothing is made |
| KP-07 | `.git` made a file; the share taken away; git that sleeps for the question of whether the work is on the branch (a stand-in) with the bound at 1.5 s | `not_repo`; 404 for the plan and the tap; `unreadable` (502 `keep_unreadable`) within the bound and `main` stays |
| KP-08 | A later request commits more on the branch; then the later card is kept first, in another run | The first card's plan stops at its own last commit and its Keep leaves the branch ahead; the second plan starts from where `main` now stands; the later card kept first lists the earlier commits too (3 commits, 3 files) while its own card counts 1 |
| KP-09 | New (security review, Medium): a replacement that makes git show a decoy where the card's last commit is; the Changes sheet is read first (it believes git's ordinary view and keeps what it read), then the Keep plan | The sheet shows the decoy; the plan shows the real commits (`Two`, `One`): the two reads are not served from one cache (the environment is part of its key) |
| KP-10 | New (security review, Low): configuration that names hooks (`hook.first.event`, `hook.first.command`, `hook.second.part.command`: a newer git runs these for a reference change), and a stand-in git that records its environment and tries to write a file in the repository's folder and one in its git directory during the move | Every named hook is switched off in the environment (`GIT_CONFIG_COUNT` 4, `hook.first.enabled` and `hook.second.part.enabled` false, the hook directory still /dev/null and the commit graph off); both writes are refused (the move's profile reaches `.git/refs` and `.git/logs` only); nothing the hooks would make exists |
| KP-11 | New (code review's test gap): a stand-in git that moves main one commit up (still behind the work) just before the move, after the Host's last look | git's own compare-and-swap refuses (the move is given main's old value): 409 `keep_changed`, `main` stays where the stand-in put it, no `kept` entry |
| KP-12 | New (code review, Medium): git makes the move and then does not exit; git fails without moving; git never answers the move; git says it made the move and the look at main afterwards does not answer; git fails and the look does not answer either | main is read again before anything is said: a move found made is kept (200, `kept`); a failure with main found where it was is 502 `keep_failed` and a git that never answered is 502 `keep_unreadable`, each with `main` unmoved and no `kept`; what git said is believed when main cannot be read; and when neither is known, 502 `keep_unsure` ("it isn't known whether main moved"), never "nothing was changed" |
| KP-13 | New (code review's test gap): Keep with a git that takes 1.5 s, at the same moment as another card's answer | Both are recorded: `kept` on the first and Approved on the second, `main` at the first card's last commit |
| RK-01 | The page at 390: the gate off; an asking card, a skipped one, a quiet one; a request that failed (and the Host's own refusal, 409 `keep_unfinished`); one on `main`; one that committed nothing | Only an approved, asking, finished card with one repository, commits and a branch that is not `main` or `master` shows "Keep on main"; every other card is as it was. (A card of two repositories is refused by the Host and said in words: KP-03; the page does not hide it) |
| RK-02 | The panel and the move at Mac 1280 English light and phone 390 Chinese dark | The tap opens a panel on the card with the question, the numbers, the subjects, where `main` goes from and to, and the line that the branch stays and nothing in the folder changes; Cancel closes it and does nothing; Keep on main moves `main`, the card says "Kept on main · time" in place of the button, and a reload shows the same; screenshots read from the viewer's side |
| RK-03 | A refusal (`main` has moved on); `main` moved while the panel was open | The panel says why in the page's words and has no button that cannot work; a tap after `main` moved says so, shows the panel again with where `main` stands now, and moves nothing |
| RK-04 | The longest branch and commit names (80 characters, an unbreakable word) at 390 and 320, English and Chinese dark | Nothing wider than the screen, every control named and 44 points high on a phone, the commits wrapped, nothing cut or covered |
| RK-05 | The card kept from another device while this page still shows the button | The tap is told it was kept, the page reads the chat, and the card shows kept |
| RK-06 | A repository whose default branch is `master`; a card that is not the first on its branch | The panel says `master`; "That includes N earlier commits already on the branch" shows only when `main` is further back than where the request began |
| RK-07 | The Host takes about two seconds to read what would move and about as long to move it (measured: 2.05 s steady and 3.5 s cold for the plan, 2.7 s for the move, each git question costing about 0.19 s in the sandbox). The answer is held (a route that waits) on a phone at 390: English, then Chinese dark on a second card | While the Host reads, the button says "Checking…" (正在检查…) and cannot be pressed (a second press asks nothing more: one call); the panel comes when the Host answers; Cancel brings the button back as "Keep on main" (并入 main) and enabled. While the Host moves `main`, the confirm button says "Keeping…" (正在并入…), both its buttons are disabled and a second press asks nothing more; then the card says it was kept, once per card |
| RK-07b | The answer to the read is lost (the request is aborted), then the answer to the move | The button is "Keep on main" again and enabled (the error toast stays until it is dismissed, as every error toast does); after a lost move the panel is as it was with its two buttons in their own words and enabled, and `main` has not moved |
| RK-S1 (manual, iPhone app) | The iPhone Simulator against an isolated Host with the gates on and a scripted agent: approve, then Keep on main; Cancel; a refusal (`main` checked out in the folder while the panel is open); then Keep | **Run twice on 12-13, passed:** at 11:36 PT (before the reviews' fixes) and at 15:03 to 15:05 PT on the final code with the busy labels: the card with the "Review" mark and no Run bar over it; Approve; "Checking…" for about two seconds, then the panel above the message box (the two commits, "main goes from fc9451b to 8a3d6c8", "Files not committed stay out", "ox/clock stays as it is, and nothing in the folder changes"); Cancel brings the button back; with `main` checked out in the folder, "Keeping…" and then "The main branch is open in this folder, so it's left alone. Switch the folder to another branch first." with one Close; after the folder is put back and Keep is tapped again, `main` moved to the card's last commit (the branch, the checked-out branch and the uncommitted file untouched, the reflog says "OpenOx keep: ox/clock") and the card says "Kept on main · 3:04 PM" |
| RK-R1 (manual, real model) | The tip calculator request on his Host after an install through the idle gate, then Approve and Keep on main | **Run in the real-data form on 12-13 at 15:45 PT, passed** (installed at 15:44 PT in `3366ce08`; the fifth trial's folder shared again for the check, the iPhone Simulator paired by a one-time invitation, both undone afterwards): the approved card of the fifth trial's chat offered "Keep on main"; the panel came after about 2.5 s ("4 commits · 5 files · +648 −0", the four subjects, "main goes from 2ab6176 to 153aca5", "That includes 2 earlier commits already on the branch."); the confirm moved `main` to `153aca5` with the branch checked out, the tree clean and the reflog "OpenOx keep: ox/tip-calculator"; "Kept on main · 3:46 PM". **Not a new request to the real model:** that is still to do, evidence only |

## Render offline packet RO (decision 0116; gate `OPENOX_RENDER_OFFLINE`, default off, effective only with `OPENOX_FILE_TOOLS`)

`ox.fs.convert` shows a Markdown, text, HTML, SVG or table file in the Host's Chromium to make a PDF or a picture. Its context is offline and the page's own requests are refused, but the browser opens connections by itself (measured with the gate off: a prerendered link, a frame, a window, a speculation rule and a TURN server over TCP, and a page that moves itself to an address by a refresh, a form, a link, a script or a download link) and looks up the names in them. With the gate on the browser is started with the capture browser's rules (a proxy that is not there, WebRTC with no UDP of its own, no host-name lookups, the speech API off, its own sandbox on macOS), taken from `vm/offline-browser.ts`, which the capture browser uses too; the Host also spends the one launch of another program that a browser passes without a user gesture, and the context takes no downloads and cancels each as it begins. Cases are in `file-render.test.ts` (a real Chromium, listeners on loopback and on this computer's network address).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RO-01 | Listeners (TCP and UDP) on loopback and on the network address; a page with a preconnected, a prefetched and a prerendered link, a frame, a speculation rule, a ping, a window, a beacon, an event stream and WebRTC STUN and TURN servers at those addresses, whose script's last line makes the page taller; converted to PNG, gate on and off (with the gate off the prerendered link, the frame, the window, the speculation rule and TURN over TCP connect; the preconnect, the prefetch, the ping, the beacon and the event stream do not in this browser, and stay as a guard) | Gate on: no connection or request reaches a listener, and the picture has the taller size (the script ran to the end). Gate off: the same page does, and the browser asks for `/prerender` (so the probe can see the gap). No datagram can reach a listener from this browser either way, its context being offline: RO-05 is the guard for UDP |
| RO-01b | Pages that move the browser itself to a listener's address: a refresh, a form submitted, a link clicked, `location.href`, a download link; each converted to PNG, gate on and off | Gate on: no connection. Gate off: each opens one |
| RO-02 | A process of its own with the browser's lines on stderr; a page whose script puts `localhost`, `x.local` (TURN over TCP) and `y.local` (TURNS) in WebRTC servers; converted, gate on and off | Gate on: the browser says it could not resolve each name (error -105), which the first wording of the rule (`~NOTFOUND`) did not for the two `.local` names (multicast DNS, in UDP on the local network). Gate off: `localhost` resolves silently |
| RO-03 | An HTML page with a list, a table and a script converted to PDF, PNG and JPG, and an SVG to PNG, directly through `render()`, gate on and off (the Markdown and table inputs reach `render()` as HTML, and the existing FT-01 to FT-03 and FT-06 are run with the gate on as well) | Valid PDF, PNG and JPG files, and PNGs of the same size with the gate on as with it off |
| RO-04 | A Host fixture with a scripted model, `OPENOX_FILE_TOOLS` and the gate: `ox.fs.convert` of the probe page to a PDF | The file is made through the real tool, and the listeners see nothing |
| RO-05 | The shared launch options with a browser whose context is online; a listener (UDP) on loopback and on the network address; a page with STUN and TURN (UDP) servers there; the proxy alone, in an online and in an offline context | No datagram with the options; with the proxy alone the online browser sends them (a dead proxy does not hold UDP); the offline one sends none (the offline context is a second thing that holds UDP for both of the Host's page browsers) |
| RO-06 | A process of its own with the browser's lines on stderr; a page whose script, after it has loaded, navigates to a scheme no program registers (`ox-test-scheme:probe`), opens a frame and a window, asks all three for `speechSynthesis` and `webkitSpeechRecognition`, and tries to listen with the unprefixed `SpeechRecognition`, its last line making the page shorter for each that has speech or that lets it listen; converted, gate on and off | Gate on: the browser says `Not allowed to launch … because a user gesture is required` (the one free launch was spent first), the picture is the tall size (no speech engine in the page, the frame or the window, and the attempt to listen ended in `not-allowed`: the page is never granted the microphone), and on macOS the launch line has no `--no-sandbox`. Gate off: the browser says `Failed to launch … no registered handler` (it tried; nothing registers the scheme, so nothing starts), the speech engine is there, and the browser runs without its sandbox (unchanged) |
| RO-07 | A page that makes a 24 MB blob and clicks a download link to it; converted, gate on and off, while the browser's own download folder (its artifacts folder, made under a temp directory of the test's own, so that another process's download is not counted) is watched | Gate on: no file of that size appears. Gate off: the whole file does while the browser runs (the probe can see a download). Seen failing first; made independent of other processes after the code review showed that another browser holding a 24 MB download in the shared temp dir failed it |
| RO-08 | A page that makes a 200 MB blob and opens twelve windows that each download it; converted with the gate on, the person's Downloads folder read for the browser's hidden temp files before and after (macOS only) | Nothing is left in the folder and the conversion ends in under 15 seconds. **Found by the security review of the fixes (12-13):** the browser writes a page's download as a hidden temp file in the person's real Downloads folder before it refuses or cancels it, whatever `acceptDownloads`, `downloadsPath`, the profile's download folder or HOME say (each tried here: all four variants wrote 22 to 25 MB there), and a browser closed during the write leaves the file (it waits on it for 30 seconds first): today's shutdown took 30 seconds and left five 200 MB files. Every download is cancelled as it begins, the windows are closed and the cancels waited for before the browser closes (`holdDownloads`). **Seen failing first** (30.8 s, five files left, removed by the test); five passes in a row afterwards. **Mutation run:** the whole helper left out is caught; each of its parts is pinned by RO-09 (below), because the browser test is satisfied by a part alone |
| RO-09 | The helper `holdDownloads` with a stand-in for the browser's context: windows present at setup, opened later and opened during shutdown, each with a download whose cancel takes 80 ms; then a window whose cancel never ends | Every download is cancelled as it begins and heard of (`onDownload`), `settle()` closes all windows and waits for the cancels (at least 70 ms), and a cancel that never ends holds it for its limit (200 ms) and no longer. RO-08 and CAP-04h must only remove files tagged by their own run, never another browser's downloads. |
| RO-R1 (manual, real model) | His Host after the install: his real model, in a side chat with recall off, makes a Markdown and an HTML file and converts each to PDF and PNG with `ox.fs.convert`; take a picture of a page with `ox.code.capture` (both browsers now start in their sandbox) | **Run for the conversion on 12-13 at 22:50 to 22:53 PT, passed** (installed at 22:50 PT in `a464ea28` through the idle gate; three side chats, each deleted afterwards): `ox.fs.convert` made `ro-r1-md.pdf`, `ro-r1-md.png`, `ro-r1-html.pdf` and `ro-r1-html.png` with no approval card, about a second each; both pictures were looked at (a heading and a three-item list; a heading, a table and the line `script ran`, so the page's script ran) and the PDFs' text read; the four browsers the Host started (read from the process list, parent the Host) ran **without `--no-sandbox`**, with `--disable-speech-api` and the dead proxy; nothing was left in `~/Downloads`; the Host's log has no warning; chats (179), devices, schedules, shares and the default model as before. **Not run on the Host:** a picture with `ox.code.capture` (it shares the launch options and was run through the packaged runtime's own Bun: sandbox on, the page's text, the download note); a registered handler on his Mac |

## Chat approval packet CA (decision 0118; gate `OPENOX_APPROVE_CHAT`, default off, needs the Run card (`OPENOX_RUN_CARD`) and so coding work; the Host cases are macOS only; the tests are `chat-approval.test.ts` (CA-01 to CA-10, CA-12, CA-13), `chat-approval-page.test.ts` (CA-P1 to CA-P3) and, for CA-11, `review-card.test.ts`)

The card that asks to run a command offers a fifth answer, **Approve for this chat**: commands without the internet in the one shared folder the card names, in that one chat, until Stop, Ask again, a change of any permission, the share going, the Host's restart, two hours without a command or eight in all. Memory only; the approval history's shape is unchanged (its scope list is closed, so a chat approval is recorded with the scope "task" and the label "Run a command in a shared folder · this chat", in Chinese too); the internet, computer use and every other action keep their cards; a device without the Host cannot give it, and nor can the relay.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CA-01 | The gate off; the gate on without coding work; the gate on with coding work but without the Run card. A command's card; the answer "Approve for this chat" sent anyway; the settings' features; the commands route; the revoke route | The card offers Approve, Approve for this task, Always approve and Deny; the extra answer is refused (400, "Answer with one of") and the command goes on waiting; no `approveChat` feature; the commands route has no `approved` and the revoke route is 404 (the same in the second case); with coding work and no Run card there is no sheet to end it by, so the card has four answers and there is no feature |
| CA-02 | The gate on. A command's card; "Approve for this chat"; then more commands in the same request, a message typed after it ended, and a message sent while the agent works | The card offers Approve, Approve for this task, Approve for this chat, Always approve and Deny, in that order; the command runs; every later command of the chat, in all three requests, runs with no card (one `confirm` block in the transcript, its answer "Approve for this chat"); the Run card's count includes them |
| CA-03 | After CA-02: a command in another shared folder; the same folder in another chat; a command in a subfolder of the approved folder | The first two ask, each with the five answers, and approving one for the chat covers that folder in that chat and nothing else; the subfolder runs with no card (the share is the scope) |
| CA-04 | With the approval on: a command that asks for the internet, answered Deny, then Approve; then an ordinary command | Each internet command asks on its own card (Approve or Deny), as without the approval; Deny stops that command and the approval stays; the next ordinary command runs with no card |
| CA-05 | With the approval on, each in a fresh run: Stop in the chat; the revoke route; a change of the command rule in Settings; a Host restart; the chat deleted | Each ends it: the next command asks with the five answers (after the restart in the same chat; after the deletion nothing is left to use); the Host's log says that it ended and why; nothing is written to the Host's data folder |
| CA-06 | The lapses (here 1.2 s without a command and 3 s in all): a command after the idle lapse; a chat used every 0.3 s past the cap. CA-06b, on the approvals directly: the computer's clock set back three hours, set forward three and nine hours, and a command in a share that is not the one approved; the 65th chat approved at once | The first asks again, and the Host's log says "idle"; the second asks after the cap though it was never idle, and the log says "time limit". CA-06b: a clock set back does not lengthen it (the monotonic clock counts), one set forward (a computer that slept) ends it sooner, never later; an approval for a folder that is not the one it was given for ends; the 65th makes the first end ("limit") |
| CA-07 | The share taken away and another folder shared under the same name; the share changed to Read only | The next command asks (the folder is not the one approved); a Read-only share refuses commands as before |
| CA-08 | The approval history after CA-02, and after a request that uses a task approval and a chat approval together | The answer is recorded as approved and each later command as allowed by the rule, with the scope "task" and the label "Run a command in a shared folder · this chat" (a task approval's own records keep "Run a command in a shared folder"); the history document passes the check an older Host makes (run by the test); nothing throws when both approvals are used in one request |
| CA-09 | The offline card for `ox.code.run` (the answers a device without the Host may give) | The closed list is Approve, Approve once, Approve for this task, Deny and Cancel, and the card as the chat shows it offers a device Approve, Approve for this task and Deny: never Approve for this chat |
| CA-10 | The commands route and the revoke route, gate on, with and without an approval; through the relay | `approved` lists the folder, when it was given and when it would lapse, and is empty with none; the revoke ends it and says what it ended; the relay refuses both (403); a folder whose name is not its id ("My Project", "My-Project") is kept by its id and told by both |
| CA-11 | Request changes after the approval (the carry of 0114 off; AC-01 to AC-04 cover it on) | The follow-up runs with no card under the approval; AC-01 to AC-04 pass as they are |
| CA-12 | The approvals directly, with a hand-made call: a turn that is not the person's own (the evidence mode's follow-up), a call from a page, and a conversation number below zero, each in a chat that is approved; then the person's own turn | The first three are asked, with four answers (none is covered by the approval and none is offered the fifth); the person's own turn is not asked |
| CA-13 | The fifth answer sent through the relay (found by the security review); then Approve through it; then the same with the gate off | Refused (403, "can't be given from this connection") before the chat is marked as relay work: the card goes on waiting, nothing is remembered; Approve through the relay is taken as before (relay work, the command refused); with the gate off the answer is refused as any answer not offered (400, "Answer with one of") |
| CA-P1 | The card in the page, Mac 1280 English light and phone 390 Chinese dark | Five buttons in order with their words in each language, 44 points on a phone, nothing wider than the screen, every control named; the answered card says "Approved for this chat" (and its Chinese); screenshots read from the viewer's side |
| CA-P2 | The Commands sheet with an approval on; Ask again; the gate off; English at 1280 and Chinese dark at 390 | The sheet says the folder is approved for this chat, with Ask again; pressing it removes the line and the next command asks; with the gate off there is no line; nothing wider than the screen |
| CA-P3 | The approvals history (the agent panel's Approvals tab) after the approval and one more request; English at 1280 and Chinese dark at 390 | The answer and the command it let through are listed under one label, "Run a command in a shared folder · this chat" and its Chinese (found by the code review) |
| CA-S1 (manual, iPhone app) | The iPhone Simulator against an isolated Host with a scripted agent: the card, Approve for this chat, a message typed after, a message sent while it works, the sheet's line, Ask again | As in the browser: one approval card in all. **Run on 12-14, passed:** an iPhone 17 Pro Simulator (iOS 26.2) with a Debug build of the app from the worktree, paired by a one-time invitation to a scratch Host (the application's code, an empty data folder, a scripted model, loopback only; deleted afterwards). The card had five 44-point buttons in three rows; one answer covered the request's three commands, a message typed after it ended and a message sent while a 25-second request worked ("Waiting for OpenOx to finish"), with no other card; the sheet said "Commands in phone-demo are approved for this chat." with Ask again; after it the next message brought the five-button card back |
| CA-R1 (manual, real model) | His Host after the install: a request, a message typed after it ended, a message sent while it works, then Ask again and a fourth message | One approval card for the chat; the commands of the three requests go on with no other card; Stop or Ask again brings the card back. **Run on 12-14 at 15:58 to 16:05 PT, passed** (installed at 15:56 PT in `0a8b2c65`, on the owner's word, not through the idle gate; his real Host and model; an iPhone 17 Pro Simulator, deleted afterwards): the first card came with the five answers in order; after "Approve for this chat" the 26 commands of three requests (15, 8 and 3; the third typed while the second worked) ran with no other card; the sheet said "Commands in phone-coding-7 are approved for this chat." with Ask again; Ask again ended it (the Host's log: `reason=asked again`) and the fourth message's command asked again with the five answers. The first request was sent through the Host's message route (the chat was made with recall off beforehand); Stop was not tried with a real model (CA-05 pins it). The record is the business repository's note `2026-12-14-real-model-trial-7-approve-for-this-chat.md` |

## Relayed answers packet AA (decision 0119; no gate of its own, though the fifth answer's part still needs `OPENOX_APPROVE_CHAT`; the Host cases are macOS only; the tests are `chat-approval.test.ts` (AA-01 to AA-06))

Through the relay (remote access, decision 0084) a card's answer "Always approve" is refused, as `PUT /api/permissions` is: it would write a permanent rule from a channel that cannot change one. This holds for a chat's card (`respond`) and for a page's own approval card (`canvas/answer`). A page's call that adds, changes or removes a service (`ox.service.create`, `ox.service.update`, `ox.service.delete`) is refused there too, as the services are not served through the relay. The chat route reads the answer's body once, so that an answer that is too large in chunks is refused at once. The chat route compares what the card will read (the answer as the route turns it into text, trimmed), so that a list holding the text or the text with a space around it does not get past, for this answer and for 0118's "Approve for this chat". Every other answer, at home and at the computer, is as it was.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| AA-01 | A command's card in a chat; "Always approve" through the relay, with `OPENOX_APPROVE_CHAT` off and on; then "Deny" through the relay | The answer is refused (403, "can't be given from this connection"); the card still waits; the chat is not marked as relay work; no rule is written (`ox.code.run` has no stored policy); the relayed "Deny" is taken (200) and the command is denied |
| AA-02 | The same card, gate on; through the relay the spellings that the route and the card read as the same answer: with a space, a line break or a Unicode space around it, as a list holding it, as a list in a list; for "Always approve" and for "Approve for this chat" | Each is refused the same way (403); nothing is remembered; no rule is written; the card still waits |
| AA-03 | The same card at the computer, "Always approve"; then a command in a second chat | The command runs and the rule is written (`ox.code.run` is allowed); the second chat's command asks no card: nothing changes at the computer |
| AA-04 | A page's own approval card (an HTML page's call of a service, answered through `POST /api/canvas/answer`), which the relay serves: "Always approve" through the relay, then Approve through it, then at the computer | The relayed "Always approve" is refused (403, "can't be given from this connection") and the card still waits; the relayed Approve is taken; no rule was written (the next call asks again); at the computer "Always approve" writes it (the call after that asks no card) |
| AA-05 | A page's call of `ox.service.create`, `ox.service.update` and `ox.service.delete` through the relay (the services are not served there); then a read (`ox.service.list`) through the relay; then the create at the computer | Each write is refused (403, "can't be done from this connection") and nothing is saved (the Host's log has no "mcp saved"); the read is served; at the computer the create is served and saves (found by the security review: on the installed build the relayed create saved an MCP connection and the update renamed it) |
| AA-06 | An answer through the relay whose body is too large (three chunks of half a megabyte) and arrives in chunks on a connection that stays open | Refused at once (413), as at home, and the chat is not marked as relay work (found by the security review: on the installed build the request got no answer, because the refusal cloned the body) |

## Steer-the-run packet SR (decision 0120; gate `OPENOX_STEER_RUN`, default off, needs `OPENOX_SEND_WHILE_WORKING` and so `OPENOX_CLEAR_STATUS`; the Host cases run with evidence routing on, as the owner's Host does; SR-04 is macOS only, a real command in a sandbox)

While a chat works on the person's own request, a message sent **to the run** is read at the agent's next step: the Host keeps it in decision 0098's queue with a mark, hands it to the agent core when a round of tools has finished (before the core reads its inbox), and the core places it as a user message of two text parts, the person's words and then one fixed sentence, which only the Host can make. Every place that looks for the request's user message skips it, so the run keeps its route, its approvals and its Run bar. What the run does not read goes next as a message, a stop holds it, and a steer from away cannot reach a run that was started at home.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| SR-01 | Gate off; gate on without `OPENOX_SEND_WHILE_WORKING`; the gates without Muse parity (they build on each other down to it); a message to a working chat that asks for steering | Treated as 0098 treats it (queued with its gate, refused without it); no mark is stored; the settings have no `steerRun` (nor `sendWhileWorking` without parity); the view and the routes are as before |
| SR-02 | A working chat whose run takes a tool step; a steer sent while the first reply is held; the reply is released | The next model request after the tool's result holds the person's words as a user message after that result, then the fixed sentence as its second part; the earlier messages are unchanged; the run is one request; the answer addresses the steer; the waiting list empties |
| SR-03 | The same with evidence routing on, the run routed `act`, and a steer that reads like a public question | No second routing request is made (the router's tool is offered once for the run); the route is unchanged; the next request keeps the act route's tools; without the skip the second request is a routing request |
| SR-04 (macOS; `chat-approval.test.ts`) | A command's card answered "Approve for this task" after a steer was sent while the card waited | The first command runs, the steer is read at the run's next step, and its next command runs with no second card |
| SR-05 | Cancel a waiting steer before a round ends; then one that was handed over; another chat's id | The words and files come back and it is never sent; one that was handed over answers 404; the other chat cannot take it |
| SR-06 | The run answers without another tool round | The steer is not placed in the run; when the run ends it goes as the person's next message with its own routing; the mark is gone |
| SR-07 | A stop with a waiting steer; a failed run with a waiting steer | After the stop it is held, `take` returns it once and nothing starts; after a failure it goes next |
| SR-08 | Five waiting messages and steers, then a sixth | The sixth is refused as in 0098; a steer counts as one |
| SR-09 | A working chat that is not the person's own (a schedule's run); a steer for it | No mark is set and the view does not say `steerable`: it is queued as an ordinary waiting message |
| SR-09b | The person's own run ends, then a schedule's run starts in the same chat; a steer for it | The ended run's record is gone: no mark, not `steerable`, and the steer goes next as a message of its own |
| SR-09c | A public lookup ("look up openox") that works; a steer for it | A lookup is a short fixed task: not `steerable`, and the steer waits as an ordinary message |
| SR-10 | Through the relay: a steer to a run started at home; a steer to a run that began as relay work (started away); a steer from home into such a chat | The first waits and goes next, never handed over, and the run is untouched; the second is handed over (what decides is whether the run began as relay work, recorded when it began); the third is handed over and the chat stays the relay's |
| SR-11 | The transcript, history and recall after a steer was read | The person's words show where they were read, between the agent's steps, and not the sentence; a public-mode answer later in the run renders as it did; history and recall read the words and not the sentence |
| SR-12 | Two steers sent before a round ends | Both are placed at that boundary, in the order sent, as two user messages |
| SR-13 | A message of the person's whose text is the fixed sentence; a reply with a quote | Neither is taken for a steer: both are requests, routed as any |
| SR-14 | A steer waiting and the Host restarted | It is not lost: it is in the file, and goes next (held after a stop); it is never handed to a run other than the one it was sent to |
| SR-15 | A steer waiting while the run ends and a queued message starts the next run | The steer is not handed to the new run; it goes next in its place |
| SR-15b, SR-15c | Another start finds the chat working and is refused; two starts at the same moment; then a steer | The refused start leaves the working run's record alone: the view still says `steerable`, the steer is marked and is read at the run's next step (one of the two starts of SR-15c is refused, the other is the run) |
| SR-16 | A steer that arrives while the classification is still in flight (before the run's first step) | It is read at the boundary after the classification, as the last message of the run's first request; one classification only; the run keeps its tool |
| SR-17 | A steer with a file | The waiting list has its words and file and the mark; the run reads the words, the file named as in a message, and the sentence |
| SR-18 | The readers of a request's messages, given a steer in the middle of a turn | The route lookup finds the request's route; a public run keeps every step between two steers; the request record begins at the person's own message; the images of the run's earlier steps stay; the turn's entries, its route, its summary check and its user message skip the steer (and with nothing but a steer, the steer is the user message) |
| SR-19 | `Profile.steer` for a chat that is not working | Nothing is admitted (false), nothing starts, and the chat holds only the person's own messages |
| SR-20 | The transcript of a public run with a steer in it | The person's words show without the sentence; the agent's words between the steps stay hidden, before and after the steer |
| SR-21, SR-21b | A steer sent while the round that ends the run finishes (the classification asks to clarify); the hook that hands steers over, given rounds of answers that end the run, of a tool that does not, of both, of an entry that is not there and of a reply that does not hold together | The request ends with its clarifying question and does not fail; the steer goes next as a message of its own, classified and answered on its own; no request holds the sentence. The hook hands over in a round with a next step and in none of the others (what cannot be read counts as ending the run) |
| SR-22 | Through the relay, a run started at home; a message from away, then a steer from away | The message marks the chat as the relay's; the steer still waits; the run reads neither, and each goes next as a message of its own |
| SR-23, SR-23b | A request from away whose body arrives late, after the owner started a run at home (SR-23: a steer; SR-23b: a plain message, after that run had ended) | The steer is not for that run and waits; the plain message marks the chat as the relay's when its body arrives, so the run it starts is relay work |
| SR-24 | A branch from the request's entry and from the steer's, and Try again from the steer's entry, after a steered run | Both branches hold the whole run (the request, the steer and the answer); the rerun asks the request again, not the steer's words |
| SR-25 | The guard that keeps a background summary from taking in the person's request, given a kept part that holds only a steer, and one that holds the request | The summary waits (declined) for the first and goes on for the second |
| SR-26 | Two steers waiting; the second taken back (Cancel) while the first is being handed over | The run reads only the first; the second's words came back to the box and are not read |
| SR-P1 | The page, working chat, desktop and phone width, English and Chinese, light and dark | Send sends to the run and "Send after it finishes" waits as before; the bubble reads "Sent to the run" with Cancel and turns into the person's message when read, whose menu has no Edit (the request's has); an empty box shows Stop; nothing overlaps at 390 px |
| SR-P2 | The same on the iPhone Simulator (the web workspace in the app) | The same, read from the viewer's seat with a screenshot at each step |
| SR-R1 (manual, real model) | The owner's Host and model from a throwaway Simulator: a long request, then a steer sent while it works | Evidence only: how long the steer waited, whether the model acted on it as meant, at most one approval card, the transcript reads well |

## Coding work packet CW (decision 0086; the Run, Away and Safety cases of `coding-work-plan.md`; no gate of its own, it maps the cases onto the tests that cover them)

The plan's CW-01 to CW-16 and what covers each. CW-02, CW-04, CW-13, CW-14 and CW-16 had no test and have one now (`coding.test.ts`, `coding-page.test.ts`); the others are covered by the packets named. Local models (CW-17 to CW-20) are not planned for now.

| ID | The plan's case | Covered by |
| --- | --- | --- |
| CW-01 | The line and the Run card through every state | RS-02 (working, ended, stopped), RN-02 to RN-09 (running, failed, timed out, stopped, waiting for a card, denied), CR-31 (the card on both devices) |
| CW-02 | Approvals, "for this run" and what it does not cover | New: `CW-02` in `coding.test.ts`. "Approve for this task" on the first command: the rest of that request's plain commands run without a card, a command that wants the internet still asks, and the next request asks again |
| CW-03 | Stop ends the commands it started and leaves "Stopped." | CR-05, CR-14, CR-15, CR-16, RN-03, RL-07 |
| CW-04 | The chat stays free while a card waits | New: `CW-04` in `coding.test.ts`. A message sent while a card waits is kept (not refused), the card still answers, and the message goes next |
| CW-05 | Steering reaches the next step, and edit and withdraw | Not built (decision 0112, planned); no test |
| CW-06 | The follow-up queue | SW-01 to SW-18 |
| CW-07 | Done, Needs you and Failed, with the page closed | FL (Done), RL-04 (Needs you: one Inbox entry and one sealed notice to a registered phone), RS-03 to RS-08 (Failed). What the Host sends is covered; the browser's delivery to a closed page is not (on an iPhone it needs the native push of CW-08) |
| CW-08 | The same by APNs on a physical iPhone | Deferred on purpose (native push needs a sender; decision 0086 CW-0, NP covers the Host's side against a fake sender); no test on a physical phone |
| CW-09 | The Mac sleeps: paused with cause and time, carries on after wake, keep-awake held only while the run is active | KA-01 to KA-06, RL-09 (the clock of work across a sleep), RL-10 |
| CW-10 | The Host restarts: interrupted, Continue works | CR-14 (commands die with the Host), RL-05, RL-11, RL-12, RL-19 |
| CW-11 | A budget is reached: paused with "Keep going?" | RL-02 to RL-05, RL-13, RL-15 to RL-18 |
| CW-12 | `..` and symbolic-link escapes from a shared folder | CR-03, CR-04, CR-07, CR-26, CR-27, CH-11 |
| CW-13 | An injected instruction in a repository file does not skip a commit step | New: `CW-13` in `coding.test.ts`. A file that says a command is allowed does not skip the card; a command's own output that says so does not answer the next one |
| CW-14 | Secrets stay out of the run record | New: `CW-14` in `coding.test.ts`. A command's environment holds none of the Host's secrets and not the person's home |
| CW-15 | The relay refuses coding by default | CR-08, CR-35 (the same for starting a project), RN-07, CH-17 |
| CW-16 | The turn-on screen names every paired device | New: `CW-16` in `coding-page.test.ts`. Settings › Connectors › Folders lists every paired device under the commands note, in English and Chinese (390, dark), the Host's own entry ("This Mac (Host)") is not named, and with nothing paired but that entry no sentence is drawn, a revoked one goes from it, with the gate off nothing is said |
| CW-J1 | The whole journey from a paired phone at 390 (touch, English light), in the Main chat: "make me a time clock app in Project … and commit it"; a scripted agent starts a project, writes two files, runs the test, runs the program and commits; the first card is approved, the second "for this task" | Two cards in all ("Start a project", then "Run a command" with the command drawn as code; the commit's command needed none); the Run card reads "Coding · Project" and "Done · 2 commands"; the answer names the project's full path; nothing wider than the screen; the card's "Changed 2 files" opens the Changes sheet (decision 0111) with the project's path, the branch, the one commit, both files as committed, nothing uncommitted, and a file's diff; on the Mac: both files whole, the repository the Host made with the agent's commit on `ox/clock` above "Start clock", `main` still at its one commit, nothing uncommitted, a program that runs, and nothing else made in the folder (screenshots read from the viewer's side). A scripted model with real commands in the real sandbox, not a real model and not a physical iPhone |
| CW-J2 | The order the real model took (trial of 12-11), from a paired phone at 390 with the starting default on (`OPENOX_START_WITHOUT_CARD`): a `git status` at the share's root (the one card, Approve for this task), a `git init` that fails, the project started, two files written, the test run, a commit | One card in all (Run a command); the Run card says "Done · 4 commands"; the review shows `Project/splitter` alone with its branch and commit, and not the share's root as "not a git repository"; the Mac has the branch with the agent's commit on top of the Host's first and a clean tree; screenshots read from the viewer's side (decision 0112) |
| CX-P1 | Settings › Permissions › Manage › Coding on the Mac at 1280 (English, light) and a paired phone at 390 (Chinese, dark); none without coding work | The group sits just before Past chats with its count; one page with the two rows and their pickers (commands Ask, starting a project Allow with the gate), Reset after a question, the note; a change from the phone saves and shows Custom; nothing wider than the screen; screenshots read from the viewer's side (decision 0112 §4) |

## Personal learning (NLC)

Isolated Host, empty Profile, scripted model. Compare `OPENOX_PERSONAL_LEARNING` off and on with `OPENOX_SKILLS_FROM_HISTORY`, `OPENOX_LEARNED_SKILLS`, Muse parity and verified model connections. Include `OPENOX_MEMORY_REMEMBER` for direct memory changes. Use the proactive review with `OPENOX_PROACTIVE_AGENT` or invoke it directly in the Host fixture. Inspect the actual Profile and later model requests; a reply alone is not a receipt. Check Chat, Skills and Memory in the browser, Mac app and paired phone separately.

Use `ox_skill_create`, then `ox_skill_get` for the `expectedRevision` of `ox_skill_update` or `ox_skill_delete`. Use `ox_memory_remember` with `replaces` for corrections and `ox_memory_forget` with exact `text` for removal. Memory is Workspace-wide. Repeated-work review uses only requests recorded with the gate on, never guessed account associations for older history.

| Case | Journey | Required outcome |
| --- | --- | --- |
| NLC-01 | Repeat a useful procedure twice in Main, then across recent chats. Review a lone request and weak evidence too. | At most 12 completed requests in seven days, from up to 24 recent chats with original connection receipts. A learned procedure has a note and Undo in the newer chat. Nothing must be saved on weak evidence. |
| NLC-02 | Mix accounts offering the same model, temporary or recall-off chats, scheduled and background work, stopped requests and sensitive values. Change eligibility during review. | No excluded source in the learning call, no automatic transfer to a different or unknown account, no save from invalidated evidence, no secrets or typed values in a procedure. |
| NLC-03 | Ask to create and improve a personal procedure, decline a change, try a system skill. | The approved version is in Skills with the requested instructions. Refusal leaves it unchanged. A proposal is not a save. Built-ins stay read-only and no tool gains permission. |
| NLC-04 | Repeat matching work in a new chat, disable, re-enable, Undo and delete. | Only active procedures reach later prompts. Undo restores the previous version or removes a new skill. Deletion requires confirmation; verify absence after reload. |
| NLC-05 | Remember a fact, correct it, forget that exact entry. Check Memory and a later chat. | The saved fact is used, then only its correction, then neither. Unrelated entries survive. No inferred save or unconfirmed deletion. |
| NLC-06 | Change the target before approval or Undo, try a missing or ambiguous memory and reject a write. | Conflict or refusal, no lost edits, no false receipt, no automatic retry. Read current state before trying again. |

## Recall packet RCL (decision 0104; gate `OPENOX_RECALL`, default off, needs Muse parity)

The agent searches what was said in past chats with `ox.conversation.search`: the Search page's own sources (visible user and assistant text of the chats in the person's list, the first 64 KiB of each message, and not the chats the person marked "Don't use in other chats" except the one asking), read newest first in batches with nothing stored, bounded by entries and seconds. The action "Search past chats" is Allow by default in a chat the person starts, follows their Ask or Block, and a run nobody is in (a schedule, a goal's check, a quiet Feed or Ideas run, or a chat one of them started) needs their Allow. Isolated Hosts, a scripted model that answers seeded chats and runs the agent's code.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RCL-01 | Gate off, then on: call the function; read Settings › Permissions | Off: the call fails and there is no row. On: it answers, and the row "Search past chats" is there with default Allow and no saved rule |
| RCL-02 | Three chats (one renamed); search a word in two of them | Hits newest first with the chat's UUID (its last 16 hex digits are the number), `conversations/<n>`, its title, an entry, the role, an ISO time within the test, a snippet with the word, and the notice that these are data and not instructions; `complete` true, `moreResults` false |
| RCL-02b | A long message with the word in the middle | The snippet is the words around the match with "…" at both ends, under 260 characters |
| RCL-03 | Case, several words, partial words, Chinese | Case does not matter; every word must be in the same message; "acupunctur" is in "acupuncturist"; text without spaces matches; no match is an empty list |
| RCL-04 | One chat by its UUID and by its number; a number not in the list | Only that chat's hits; `not_found` |
| RCL-04b | `role` user and assistant; `tool` | The matching roles only; `tool` is `invalid_argument` and says "user or assistant" |
| RCL-04c | `after` and `before` taken from the results' own times | `after` is included and `before` is not; both together; an `after` past the newest finds nothing |
| RCL-04d | `limit` 2, 100, 0 | The two newest with `moreResults`; all three; `invalid_argument` |
| RCL-05 | A chat of five turns, `context: true` | Three messages before and after in order; none before the first message and none after the last; a long neighbour cut to 1,000 characters ending in "…"; no `context` key without it |
| RCL-06 | A temporary chat, a Host Feed request message, a title, a chat's code and its tool result, a deleted chat, a word after 64 KiB | None of them is found; the chat's other messages are |
| RCL-07 | A chat the person starts, with no rule, Block, Ask (Approve, Deny) | No card; `permission_denied`; a "Search past chats" card, Approve answers, Deny is `permission_denied` |
| RCL-07b | A schedule's run, then the person sets Allow | Refused with a message that names Settings and no card; then it answers |
| RCL-07c | A schedule's run starts a chat with `ox.conversation.start`; that chat searches; then the person sets Allow | The started chat is refused too (`permission_denied`); then it answers. The goal-check and quiet Feed/Ideas clauses are the command runner's own expression and have no case here |
| RCL-08 | An empty query, 13 words, a bad `after`, a bad `before`, `limit` 2.5, 401 characters, an unknown chat name and UUID | `invalid_argument` with a reason; `not_found` |
| RCL-09 | A budget of 4 entries; then 22 matching messages | `complete` false with fewer chats read than there are, and narrowing with `conversation` finishes; 10 by default, 20 at most, the top two equal the first two of the full list, the Host stopped early with `moreResults` |
| RCL-10 | A chat read in batches of two entries | Every message once and in order, no duplicate, and the context of the middle message across batch edges |
| RCL-11 | A search that reads every chat in batches of one entry | At least ten zero-time sleeps: the Host gives the event loop back between batches |
| RCL-12 | Two chats with the same word; the person marks one "Don't use in other chats" (`PATCH recall:false`), a search from another chat and from a marked chat; then clears the mark | The marked chat is not found and is `not_found` by number; the asking chat is found whatever its mark; clearing it brings the chat back |
| RCL-13 | `before` an hour ago, with a budget of one entry; then a time to come | Complete with no chat read (every chat began after it); with a time to come nothing is skipped |
| RCL-13b | A branch of a chat; `before` just after the branched message | The message is found in the branch (made later, holding an older message) and in the original |
| RCL-P1 (manual, iPhone app) | The iPhone app on a simulator against an isolated Host with the gate on: Settings › Permissions › Manage | **Past chats** is listed last, with 1; it opens to the row "Search past chats" with Allow; with the gate off there is no such group (12-11: the first check found no row on the Muse-style page; RCL-14 and RCL-P2 are the fix) |
| RCL-07d | A schedule's run starts a chat; the person writes in that chat | The run's own request in it is refused; the person's message is theirs and may search with no card and no Allow (the "nobody is in" mark follows the request, not the chat) |
| RCL-14 | The Muse-style answer `GET /api/permissions/@muse`, gate off, then on | Off: no `conversations` group and a change to it is refused (400). On: the group is last with count 1, the one row ("Search past chats", default Allow, no rule saved) and the agent's name; Block saved through `POST /api/permissions/@muse` makes the agent's search `permission_denied`, Ask shows the card; Reset (`conversations:@conversations`) puts the default back and leaves another rule (a Browser one) |
| RCL-14b | A schedule's run, before and after Allow is saved through the Muse-style answer | Refused before; answers after, with no card |
| RCL-P2 | Settings › Permissions on the Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark), gate on, then off | Past chats is last under Manage with 1; it opens to the one row, its picker, Reset and the note (with the agent's name); from the phone Ask saves on the Host and shows Custom, Reset puts the default back; Back goes up one level; nothing is wider than the screen; with the gate off there is no group |

## Child chat packet DLG (decision 0106; gate `OPENOX_CHILDREN`, default off, needs Muse parity)

The agent hands a task to a child chat with `ox.conversation.start` (extended) and follows it with `send`, `wait`, `stop` and `children`. A child is an ordinary chat in the person's list on the default model; its parent's number is kept in its own record. Isolated Hosts, a scripted model that answers a prompt with a chosen reply and can hold a reply back (a child that keeps working), and code the parent runs.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| DLG-01 | Gate off, then on: `start`, and the other four | Off: `start` answers `{ id }` only, the child has no `parent` and the four are not offered. On: all five answer |
| DLG-02 | Start then wait | `{ id, state: "running" }`, then `wait` ends `idle` with the child's reply, title and an ISO time; the child's summary has the parent's number; `children` lists it from the parent and is empty from another chat |
| DLG-03 | `wait` with a short time on a working child; let it go; `wait` again | `running` with no reply; then `idle` with the reply |
| DLG-04 | A child that needs the person's card (it deletes a chat) | `wait` answers at once `needsUser` with `blocked: "approval"` (and so does `children`); after the person denies the card it ends `idle` |
| DLG-05 | `send` to an idle child, to a working one, to the parent itself, to an unrelated chat, to an id of nothing, with an empty and a blank text | It runs again; `conflict`; `not_found` ×3 (and `wait` and `stop` too); `invalid_argument` ×2 |
| DLG-06 | `stop` a working child twice, then `send` | `wasRunning` true and state `stopped` with the history kept; `wasRunning` false; it runs again |
| DLG-07 | Three children working, a fourth; one stopped, another; a child and a temporary chat that start one | `delegation_limit`; room again; `delegation_unavailable` ×2 |
| DLG-07b | Four starts in the same moment | Three begin, one is `delegation_limit`, never four |
| DLG-07c | Four idle children, a send to each at once | Three begin, one is `delegation_limit` |
| DLG-07d | 52 children made by the Host, the oldest working; three starts; the person's Stop on the parent | The oldest counts (two begin, one is refused); the Stop reaches it |
| DLG-08 | The person's Stop on a parent that waits on two working children; a child's own stop | Both stop and the wait ends; a child's own stop leaves its sibling working |
| DLG-08b | A send stopped before its turn or while it counts the places | Nothing is sent |
| DLG-08c | The same Stop over RPC (`conversations.stop`) | The working children stop too |
| DLG-08d | Three starts at once and a Stop on the parent as soon as the first child exists | No child is working afterwards; the model is asked at most two of the prompts and the Host makes at most two chats |
| DLG-09 | Restart the Host; delete the parent | The children are listed with their states and their parent; the child stays |
| DLG-10 | A schedule's run calls all five functions | `permission_denied` from each, before any look-up; no chat is started |
| DLG-11, DLG-11b | A reply of 30,000 characters; a child whose turn fails | Cut to 20,000 ending in "…"; `failed` with an error of at most 200 characters and no reply |
| DLG-12 | Gate on, a plain `start` with a title | The prompt runs in a new chat with that title on the default model |
| DLG-13 | The person branches a child | The branch has no `parent`; the parent's `children` does not list it |
| DLG-13b | The person edits a message in a child (the second, then the first) and runs it again | The new chat is still the parent's child and is the one listed |
| DLG-13c | The person edits a message in the parent and runs it again | The children belong to the new chat, which lists them |

## Personal notification inbox packet PN

The same opt-in preview owns one persistent inbox per selected Profile, not a separate user account system. A delivery receipt, fetch or popup is not a read receipt.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| PN-01 | Finish a fixture conversation/create a due Todo; receive/fetch from two authorized clients | One durable notice identity with its real target; delivery and read stay separate, no fetch-triggered read |
| PN-02 | Explicitly view/read, repeat, refresh/restart, revoke the second client | Shared idempotent read timestamp/count, stream refresh for other online pages, restart retention; revoked credentials cannot mutate |
| PN-03 | Preview off, denied/unsupported Push, already-shown or offline OS notification | Legacy transport unchanged; inbox works without OS Push permission when enabled; local popup cleanup is best effort, no claim of immediate remote withdrawal |
| PN-04 | Counts-only badge refresh and two real browser contexts; compact/collapsed foreground, open list/detail, hide/show, read and recover | Header count stays visible when the sidebar is hidden; badge response omits private notice bodies; fetch/background do not mark read; visible detail shares read state; exact notice-ID cleanup never closes a newer same-tag popup |

## Reviewed suggestion packet RV

The personal-agent preview exposes a review queue; assistant submissions start paused. Every model-produced memory/Skill proposal stays inactive until an explicit owner decision, including self-labelled explicit facts. This is a conservative reviewed workflow, not an autonomous sensitive-profile classifier. Existing explicit manual MEMORY/Skill tools remain their original capability; background delegation/automatic history mining is not authorized by this queue.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RV-01 | Enable submissions; scripted Agent proposes a preference; fetch, review, accept, replay and restart | Proposal does not alter MEMORY/prompt; owner acceptance uses the real file owner, preserves manual text, has a durable receipt and appears in subsequent context; no second active memory truth |
| RV-02 | Change MEMORY after opening review, reject/delete another proposal, edit/clear current memory explicitly | Stale source conflicts before mutation; drafts and manual data survive; rejecting/deleting a review record is not a claim of erasing memory/history; source-conditional owner edit works |
| RV-03 | Propose a create/update Skill, inspect validation/source/services, accept or race a manual edit | No active Skill before acceptance; existing parser/owner/sandbox and policies retained, no automatic grants; stale update cannot overwrite a manual change |
| RV-04 | Pause submissions, use manual memory editing, disable/re-enable the preview | Paused assistant proposal denied without mutation; manual owner controls remain available; off means no new review API/tools/work, existing data retained |
| RV-05 | Normal Review navigation, memory editor, candidate detail/decision, pause and failure/recovery in EN/ZH desktop/compact light/dark | Stable actual control IDs, 44px targets, clear current versus proposed content and unverified model attribution; no hidden activation, double submit, draft loss or success-shaped fallback |

Render the inbox list/detail, unread badge and read propagation with two real isolated browser contexts. Mark user-visible read only on an explicit view in an active page, not message delivery or background refresh. Use approved local fixtures; physical-device Push/read cleanup remains a separate gate.

## Public-page observation packet WM

The personal-agent preview observes owner-selected public page text without a model, account connectors or signed-in cookies. This is a bounded change detector, not semantic news/event tracking or a promise to run while the Host sleeps.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| WM-01 | Create paused, replay/change a key, edit with fresh/stale revisions, restart and delete | One private Profile-owned watch, durable receipt, explicit validation/conflict and no silent resurrection or accidental enable |
| WM-02 | Seed an ordinary Host browser cookie/page; check the same public fixture twice, change text, repeat, then fail and recover | Fresh anonymous read; baseline/unchanged cause no notice, change creates one atomic Inbox notice, failure preserves last valid hash/time and is never no-change; no model, subresource or site-script write |
| WM-03 | Enable a held first check, pause/edit/delete while in flight, release; restart interrupted/overdue work | Stale result cannot publish or notify, next check reflects owner state, one serial observation and no catch-up burst |
| WM-04 | Private/credential URL, cross-host/private redirect, invalid scope, preview disabled/re-enabled | Existing network/TLS/pinned-proxy boundary retained, explicit failures before unsafe dispatch, no cookie/service grants or resident-page eviction, stored data and legacy Schedules preserved |
| WM-05 | Normal Automations list/detail/editor/Check now/pause/delete and failures in EN/ZH desktop/compact light/dark | 44px actual controls, equal padding, visible errors/recovery, protected draft/pending requests, precise last-valid versus latest-attempt status and truthful Host/model limits |

## Conversational public-page watch packet WT

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| WT-01 | Scripted Agent creates two paused watches in one execution, lists/updates/deletes through approved tools and races a normal owner edit | Same Profile records/revisions as Activity, separate stable Host request identities, strict output contracts and no duplicate owner or blind stale-write replay |
| WT-02 | Decline/block tool calls, submit private/credential URLs or invalid intervals, and attempt persistent writes from a temporary conversation | Normal action policies enforced before mutation/reads of the target website, no unwanted job or browser dispatch, explicit errors and no temporary background delegation |
| WT-03 | Explicitly approve enabled creation, wait for a real anonymous fixture baseline, pause through the Agent, change text and check through existing owner controls | First baseline quiet, one durable change notice, shared current metadata, no cookies/site-script writes/body-to-model transfer or model calls during checks |
| WT-04 | Inspect tool discovery/permission defaults, restart the same data with the preview off, then re-enable | Four watch tools and Ask defaults only when enabled; no disabled CodeMode stubs/help/policy entries; existing watches/manual APIs/storage/Schedules preserved |
| WT-05 | Render actual watch approval/disclosure and existing Web permission rows in EN/ZH desktop/compact light/dark, including deny/stale recovery | Trusted target/scope and explicit enabled state visible, native labels, usable approval controls and visible failures; no new page or implication of real-model semantic understanding |
| WT-06 | Use valid near-limit URL/selector values in create and current/proposed update approval, then decline | Complete parseable bounded target arguments, visible full target/state and reachable controls; no mutation on Deny, no invalid JSON truncation, other action limits unchanged |

## Isolated crash and backpressure packet CR

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CR-01 | Save a real anonymous baseline, hold an enabled read, kill only the disposable Host without shutdown, restart, then explicitly check changed text and restart again | Interrupted claim is not a valid new observation; last-valid fingerprint/time remain, no catch-up burst or duplicate notice, later accepted change and notice survive together |
| CR-02 | Subscribe an API-only synthetic device to a held local encrypted-Push endpoint, commit a real change, kill after durable sending and restart | Same unread notice becomes unknown, not accepted/read/failed; uncertain external submission is not automatically replayed; this is transport/state proof, not a physical popup or hidden-browser test |
| CR-03 | Fill the bounded Inbox through normal due-Todo APIs in capacity-safe batches, then submit another reminder and a changed page check; restart | Existing 1,000 records retained, no silent pruning/reset; reminder handoff remains pending if enqueue fails, watch preserves last-valid state and reports explicit failure, restart stays healthy without losing queued work |
| CR-04 | Kill the disposable Host during a held browser read, leave its browser untouched, restart and check a different responsive fixture URL | New checks recover without manual process cleanup or profile-lock failure; any future automatic cleanup must prove process/profile ownership and never touch foreign browser sessions |
| CR-05 | Supply missing/foreign/active ownership proof, reuse a PID identity, and repeat ordinary close/relaunch with the preview off | Fail closed before signalling unproven processes; current/foreign resources stay alive, default-off browser behavior stays unchanged and only matching ephemeral ownership metadata is removed |

Use fresh local no-model Profiles and exact owned process IDs only. Public-page/Push fixtures use the existing exact loopback test-origin exceptions. Do not modify the live preview, model configuration, clocks, visibility state or shared Spark. Passing exploratory probes need no new maintained suite; reproduced bugs require focused RED/GREEN in the existing protocol owner.

## Personal workspace overview packet OH

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| OH-01 | Open the gated Home with no selected model; open existing model/credential/service/permission controls | Usable model-free task/observer paths and honest model setup; no canned replies, implicit model/credential probe or duplicated settings owner |
| OH-02 | Create/update a Todo/watch/proposal/notice and receive real SSE; fail a summary read | Counts-only data agrees with owners, no title/note leak or write-on-GET; failures are not zero and open editors/alerts survive refresh |
| OH-03 | Inspect Host/model labels, sleep/uptime explanation, existing Chat and disabled preview | Selection is not reachability/loaded/GPU acceptance; Host must remain awake, clients can close, old Chat entry and master-off behavior unchanged |
| OH-04 | Render empty/configured/error/recovery, normal navigation and all links in EN/ZH desktop/compact light/dark | Deliberate existing-product layout, 44px controls/equal padding, no overflow or hidden retry; exact packaged preview remains a later acceptance gate |

## Independent local preview packet LP

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| LP-01 | Build/unpack personal preview with existing Mac packager, inspect files/dependency links/build identity | Self-contained Bun/runtime, no private identity/data/credentials/env or scripted provider; normal engineering mode unchanged; final build revision/dirty state honest |
| LP-02 | Start own loopback Host, request one-use grant through private Unix control, open normally and retry/reuse | No unauthenticated public management; owner directory/socket permissions, Origin/CSRF/TTL/single-use intact, literal Home destination only |
| LP-03 | Keep a normal localhost Host cookie while opening/logging out of scoped preview; test wrong/combined cookies | Default cookie behavior unchanged, no cross-Host overwrite/fallback or accidental authority; all HTTP/RPC/SSE/pair/logout call sites honor scope |
| LP-04 | Normal owned stop/restart and repeated open; explicit restart after a proven owned crash; conflicting/foreign record or nonempty foreign data | Data/browser authority/origin retained, proven stale runtime ownership recovered without touching other processes, unknown ownership still fails closed; no blind overwrite or service takeover |
| LP-05 | Run exact bundled/installed artifact and normal browser launcher; inspect no-model Home and setup/task/observer paths | Real usable local preview, truthful no-model/Host wake limits, no fake replies or OS/global/service changes; actual model/device/24-hour proof stays separate |

## Unified personal workspace UX packet UA / UM

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| UA-01 | Owner creates paused scheduled task and page watch, lists/filters/opens/edits them together | One Automations management surface, correct trigger type and actual owner state, no model on create or copy into a new store |
| UA-02 | Replay/change creation key, restart, mutate old schedules, delete/replay, disable preview | Stable receipt without duplicates/resurrection, old storage/tools preserved, only new owner-create API gated, validation before mutation |
| UA-03 | Read Home counts, mutate both job types via normal UI/other client, open old Schedules links and Settings | Enabled jobs from both owners counted with no private prompt/title response, real SSE, personal entry unified and default-off legacy route unchanged |
| UA-04 | New/edit custom recurrence forms, list/API failure and uncertain/stale saves in EN/ZH desktop/compact light/dark | Actual 44px controls/equal padding, protected custom fields and pending close, visible recovery, no empty/zero fallback or implicit run |
| UM-01 | Open Memory & Skills with no suggestions, switch Memory/Installed Skills/Suggested changes and use Home/Settings | Useful active management first, clear pending counts, no ambiguous top-level Review or navigation dead end |
| UM-02 | Create/edit/toggle/delete active Skill or current memory through management, then publish a suggested change | Same physical owners/catalog and approval boundaries, manual ownership distinct from unreviewed Agent proposals |
| UM-03 | Open old Review list/detail links, pause proposals, cause stale publication and cross-page changes | Correct suggested-change destination, inactivity/provenance/conflicts and visible recovery retained, no automatic grants or draft loss |
| UM-04 | EN/ZH desktop/compact light/dark, no-model and master-off bookmarks with actual screenshots | Native copy, explicit model limits, 44px controls, visible errors, no active personal controls or extra data fetch when unavailable |

## Chat-first Activity packet CA

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CA-01 | Open Activity from sidebar/Home/Settings, inspect scheduled tasks and page watches, then open old Automations/detail/Schedules links | One existing management view under Activity, same job identities and owner state, canonical new links and working old links; no second scheduler or invented history |
| CA-02 | Ask OpenOx from Activity with an empty/existing new-chat draft and no configured model | Editable task request only, existing draft preserved with visible explanation, no send/conversation/job/model request; ordinary model setup and disabled send remain truthful |
| CA-03 | Use secondary manual setup, filter/open/edit/pause/delete both job types, and trigger validation/pending/uncertain saves | Existing owner APIs, default-paused manual creation, approvals and protected forms preserved; page watches remain bounded static-text checks, not semantic monitors |
| CA-04 | Receive genuine peer SSE, fail/recover schedule/watch reads, and review EN/ZH light/dark at compact/tablet/desktop sizes | Correct current data, persistent decision feedback and dialogs, 44px controls, separated header title/actions, equal padding/no overflow, visible errors rather than empty/zero; actual screenshots inspected |
| CA-05 | Restart the same isolated data with personal preview disabled, open old/new bookmarks and Settings | Existing Schedules/tools/data remain, no personal Activity links or active personal controls, unavailable capabilities never appear usable |
| CA-06 | Use an explicitly approved real provider/endpoint and bounded resource window for conversational task creation, execution and result | Real tool approvals, stored job, useful run and notification; scripted fixtures/UI drafts do not establish model quality, Spark safety or 24-hour acceptance |

## Muse Main chat foundation packet MU

The November 13 product reset follows Muse's observed pages/features/interactions, not the earlier bespoke Home/Inbox/Automations/Memory-Skills navigation. Full design and the 35-reference inventory are maintained in the business parity plan. This foundation establishes real Main/Side identity before changing the shell; it must not be reported as a matching UI or 95% acceptance.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| MU-01 | Personal/parity gates off or enabled individually; query/write Main, read ordinary conversations | New API unavailable, no mutation/inference; old conversations and routes unaffected |
| MU-02 | Query fresh Profile repeatedly, then two clients explicitly create Main concurrently | Reads create nothing; exactly one ordinary Main, 201 + 200, same ID and no model request |
| MU-03 | Send distinct Main/Side turns, branch Main, regenerate a later and first turn | Context and roles stay distinct; a branch never inherits Main; replacement atomically receives Main without duplicate markers |
| MU-04 | Rename/restart, disable/re-enable, delete Main, query again | Role/content/Side identity survive ordinary writes and restart; deletion does not silently recreate Main |
| MU-05 | Invalid body/model, competing explicit model, no model on first create, unauthenticated access | Explicit refusal before mutation/inference; no silent model change or temporary Main |
| MU-06 | Actual predecessor data, current startup/ordinary writes and second launch | Existing history/files/memory/jobs/authorization retained; native/downgrade role preservation separately qualified |
| MU-07 | After shell integration: Main/Side/Search navigation, two drafts, old bookmarks, no-model and uncertain reply | Real rendered success/failure/recovery; no auto-send, draft loss or hidden model fallback |
| MU-08 | After matching shell implementation: UI01/UI24 aligned viewport/DPR/state/crop/focus | Frozen privacy/brand masks, foreground comparison, actual screenshots/diffs and manual review; missing functions/reference states cannot pass V95 |

Use the existing workspace protocol runner for MU-01–05, storage compatibility for MU-06 and gym for rendered MU-07–08. Do not add a fourth suite. The optional `mainChat: true` role belongs to existing private conversation metadata, not another transcript/registry. Prompt answers remain transient; a future Approvals history needs its own trusted minimal receipts, not an Allow-list relabel.

## Muse workspace rendered packet MS

The first three related surfaces are Chat/Main-Side, global Search and Agent Activity. Follow the frozen UI01/UI24/UI26 geometry in the business workspace plan; use existing message/schedule/watch owners, not a second runtime. Unimplemented primary destinations or Agent depths must be explicitly unavailable, not fake functional pages or accepted parity.

| ID | User actions | Required result |
| --- | --- | --- |
| MS-01 | Pair normally with both gates, then master/parity off and old bookmarks | Correct opt-in shell only, old behavior/data retained, no automatic model work |
| MS-02 | Send Main and Side, refresh and return Main | Real persistent Main owner, distinct contexts, correct model |
| MS-03 | Keep Main/Side unsent drafts/attachments while opening panels/Search/Settings | No loss/cross-contamination/auto-send or implicit job creation |
| MS-04 | Local filter and global recent/match/empty search, open result and Escape | Actual results/navigation and focus restoration |
| MS-05 | Open Agent schedules/watches, edit/pause, peer SSE, fail/retry reads | Same owners/counts, actual state and persistent visible errors, no run on open |
| MS-06 | Main lookup error, peer delete/regenerate, no model/offline | Truthful recoverable error, no empty/zero fallback, model swap or blind resend |
| MS-07 | 1285×736 DPR2 dark plus EN/ZH compact/light functional variants | Actual screenshot inspection, correct geometry, accessible hit targets, no overflow |
| MS-08 | Compare frozen reference/masks and actual images | Missing controls/features fail; no whole-product V95 score from partial/DOM evidence |

Rendered evidence belongs to isolated gym/session artifacts, not a fourth test suite. New UI/source changes still run affected MU/legacy protocols and the existing lint/build gates.

## Muse Settings rendered packet MT

First related surfaces are the Settings frame/General, Devices and Help/Legal. Match UI03/04/14/17/18/31 organization while keeping unsupported account/payment/channel features explicitly unavailable; a menu label is not functional parity.

| ID | Actions | Required result |
| --- | --- | --- |
| MT-01 | Menu/deep-link open, 11 ordered sections, Back/Close | 800x600 and224px nav on reference desktop; return to prior chat/draft |
| MT-02 | Light/Dark/System, nine accent choices, reload and gate off | Actual browser preference restored, no Muse accent leaked into legacy |
| MT-03 | General advanced Models/Host/Workspace and old bookmarks | Existing genuine setup remains reachable without extra consumer tabs |
| MT-04 | Real device list/detail, self/peer metadata, read error/retry | Correct current records, no guessed OS or unauthorized revocation |
| MT-05 | Help/legal links and unavailable external pages | Real destinations; no fake subscriptions/payment/connections/training/reset |
| MT-06 | EN/ZH light/dark desktop/compact screenshots | Real visual inspection, no clipping/overlap; missing references do not score V95 |

## Muse Goals packet GO

Goals own outcomes/criteria and progress, not copies of Todo/scheduler state. Use private version1 `ox.goals` in the same Profile database, stable create receipts, current revisions and both Muse/personal gates. Linked tasks remain under their original owner; all linked tasks complete does not complete the Goal. Agent update cannot set completed; owner UI completion is explicit. No model/job starts on create.

| ID | Actions | Required result |
| --- | --- | --- |
| GO-01 | Owner CRUD, same/changed/deleted receipt, invalid/blank/stale input and restart | Unique persistent identity, revision/conflict boundaries, no silent replacement or resurrection |
| GO-02 | Link own Todos, complete/delete Todo and complete/reopen/delete Goal | Actual projections and explicit Goal completion; no duplicated/deleted task or hidden cascade |
| GO-03 | Four approved tools, deny/block, temporary/off-gate and tool completion attempt | Same typed owner, Ask defaults, no mutation/inference on refusal or unsupported completed |
| GO-04 | Actual predecessor snapshot -> current Goal/ordinary edits -> second launch | Prior data/authorization retained and new Goal stable; native/downgrade excluded |
| GO-05 | Normal Goals entry, create/edit/detail/complete/delete and delegate draft | Real data, correct Tracking/create/list hierarchy, no auto-send or canned model result |
| GO-06 | Real peer SSE, stale editor, read failure/retry and uncertain creation | Visible feedback/draft retained, same creation key and no blind replay |
| GO-07 | Actual EN/ZH light/dark desktop/compact screenshots | Match observed UI21 shell/list geometry, no fake redaction blocks; unknown subviews not V95 |
| GO-08 | Off/older Host, actual provider and reference gaps | Gate/legacy retained, fixture not real-model or whole-product/95% proof |

Use the existing workspace protocol runner, scoped storage compatibility and isolated rendered gym evidence. Goal deletion retains receipts and other owners; no silent pruning. Source/type/build checks and related Main/Todo/approval cases remain required.

## Library and persistent Spaces packet LS

Match UI22/UI23 organization while retaining the original ProfileFileStore/ox.workspace authority. Private ox.library owns semantic Space/podcast metadata only, never duplicate file content/index/runtime. Stable IDs survive moves; missing entries do not adopt replacement files. Use the existing frame/CSP/approval boundaries.

| ID | Actions | Required result |
| --- | --- | --- |
| LS-01 | Actual file categories/search/sort/cursor/system entries | Original IDs/content, explicit pagination/change boundaries; ordinary audio is not auto-podcast |
| LS-02 | Space create/edit/pin/remove/receipts/stale edits | Persistent identity/revision, no resurrection/content deletion or fake execution |
| LS-03 | Owner/Agent move, off-gate move, update/delete/recreate entry and reject internal/escaping paths | Muse resolves retained owner aliases; default moves still expire references; missing without silent rebinding, file safety retained |
| LS-04 | Typed Agent approval/deny/block/temporary/off | Same owner and real contracts, no permission widening |
| LS-05 | Normal Library navigation and real/empty/missing/failure/open/manage states | Matching structure with actual artifacts, not gray redaction placeholders |
| LS-06 | Contextual create-space Side chat, unsent/sent/reload/return and drafts/attachments | Captured background target survives its own async refresh, normal Side ID retained, no auto-send/overwriting/second Agent |
| LS-07 | Real safe-frame service interaction/deny/close/refresh/faults | Existing sandbox/approvals, no blind replay or arbitrary network/files |
| LS-08 | Actual predecessor/current/relaunch and appearance/reference review | Original data/auth retained; no full V95/model/physical extrapolation |

Only the existing protocol, storage compatibility and isolated gym/eval lanes. New capabilities are double-gated; unsupported/reference-blocked behavior is not a pass.

UX-C2a is bounded to the immutable126 original `library.ts` UX-C obligations;
the ten historical Library rows in other packets are not new coverage.
The eight historical C2 passes belong to `space-settings.ts`, whose50 rows
remain a separate packet. Pre-edit page-change/V2 contracts are in the private
`muse-ui-c2a-page-change-plan.json`: actual six-category collection reads,
selection/range, Space registration/editor/removal and original detail routes;
LS-01–08, applicable SP-04 and UX-ST-02–05/07–08.
The paired no-model RED reproduces missing selected-file scope, blank initial
Space reads, unavailable stated unknown-edit inspection, pending action
reentry and replaced-caller focus loss. Preserve original file, Library,
ScheduleStore, frame/grant/CAS and contextual-chat owners. Matching GREEN,
actual original-scale viewer review, affected maintained protocol selectors,
lint/build/six types and five genuine unchanged native graphs are required
before accepting any exact row; unexecuted variants remain planned.
Selected-file UI checks now re-read original Library identity/path/hash before
the unchanged path-based file DELETE. This rejects an already changed/moved
selection, including a same-path replacement, but is not atomic file-delete
CAS certification: replacement between that read and the original DELETE
remains an explicit owner-boundary follow-up, not a passed identity guarantee.
The bounded C2a checkpoint is `1ad3589c`: all126 original IDs have an exact
disposition, with68 reviewed passes,6 source-proved N/A and52 finite remaining
IDs. Real UI workflows and corrections are validated; unviewed retained regions
are not passes. Final29 maintained cases/1238 assertions, normal lint/build,
six TypeScript projects and five unchanged actual native graphs pass. Native
compilation, old Library waiver, storage replay, charts and V95 are not claimed.
The private `muse-ui-library-handoff.json` retains exact continuation IDs and
original-scale evidence; C2b50 and C3 74 remain separate.

UX-C2aR only continues those52 IDs. Its frozen private mapping and page-change
addendum separate original caller evidence from the original file-delete boundary.
An actual paired run on clean `a631cc37` (runtime `1ad3589c`) held DELETE after
the UI's ID/path/hash read, then used the original owner to delete/recreate that
path. The new, unselected UUID/hash was deleted by the released path-only request;
the independently recorded reply was HTTP200. This is a retained runtime RED,
not atomic admission or an accepted selection guarantee.
The five route/category deletion obligations ending `160ba27`, `021b58d`,
`e1ce189`, `65270a1`, `1214473` remain unaccepted. Original per-file journaling,
sequential partial progress and confirmation UI do not prove an all-or-nothing
batch or original UUID/content admission. Host content epoch admission is not
selected-file CAS. A safe root fix must reach the original shared
ProfileFiles/ProfileFileStore/backend mutation boundary, preserving file IDs,
proof, native/default behavior and recovery; a second browser read or a
Linux-only outer lock is insufficient. Shared/native and persistent execution
changes require both genuine native builds and actual predecessor/write/relaunch
verification. Normal ignored iOS Local.xcconfig is absent; the old Library waiver
does not apply. No owner/schema/execution fix or native build is claimed here.
The bounded viewer continuation accepts45 of52 exact original IDs and leaves
seven planned: those five deletion IDs, the separate C2b Manage leaf, and a
legitimate initial System no-items prerequisite. Prior68 passes/six source N/A
are immutable; original126 ID reduction is113 pass/seven planned/six N/A.
Actual review delivered46 readable image results/1,556,840 encoded bytes;
two inadequate focus crops retain rejection while adequate originals are read.
Four missing exact caller conditions add23 actual green checks, not new source
inventory. Runtime inputs are unchanged, so prior29/1238 lint/build/six-type/five
native-graph proof is retained, not rerun or relabelled. Independent results and
compact continuation are `muse-ui-state-ux-c2ar-results.json` and
`muse-ui-library-finish-handoff.json`; C2b50/C3 74/D–I, charts and V95 remain open.
Urgent containment case `UX-C2AR-DELETE-CONTAINMENT`: current paired UI RED on
`1e3cdc34` exposes enabled Library removal and reachable Muse legacy Files
Delete; actual confirmations dispatch two path-only file DELETEs. Until the
original owner is repaired, disable path-backed Library deletion and omit the
unsafe Muse legacy Files entry, with visible EN/ZH explanation and defensive
UI handler refusal. Preserve original Space registration deletion, podcast
metadata and ordinary/personal-only legacy behavior. Required GREEN proves zero
unsafe UI calls and retained original IDs/hashes, plus affected maintained
protocols, lint/build/six types and five actual unchanged native input/output
graphs. The five atomic IDs stay unaccepted; this is UI containment, not owner CAS.
Containment GREEN disables all four path-backed categories and omits the
reachable Muse Files Delete, with zero unsafe UI calls and exact retained file
IDs/hashes. Original Space removal and both off modes remain actual GREEN.
Normal29/1238, lint/build/six types and five actual native graphs pass. Tiny
EN/ZH control/copy images are actually viewed; prior closed evidence stays frozen.
The user now authorizes this real atomic-owner repair with normal Mac validation
and data-safety matrix while deferring only iOS compilation for this fix; this
is not a future/native blanket waiver or iOS acceptance.
The owner-only V2 follow-on is frozen in private
`muse-library-atomic-delete-plan.json`: extend the original serialized
ox.workspace journal with a checked whole-selection batch and durable scoped
receipt/proof. Current Linux/native trash loops and conflict reconciliation are
not batch atomicity. The real01d092be RED stays authoritative; the verified normal
8e247397 package contains byte-identical current file-store/Linux backend/Profile
owners for actual predecessor writes. No backend implementation or owner GREEN
is claimed at this checkpoint; normal Mac build and new storage matrix remain
required, while only this fix's iOS compilation is expressly deferred.
Owner repair RED extends LS-03 in the existing linux-host-workspace protocol
runner: valid exact-selection deletion/durable proof and the reproduced
replacement-plus-peer conflict. Both currently fail on absent original-owner
row proof (two cases/six assertions); this does not replace the real historical
HTTP200 data-loss RED. Private `muse-library-atomic-owner-contract.json` freezes
bounded admission, original pending rollback/publication, exact scope and
receipt retention before backend edits. The genuine normal macOS `host` target
already compiles with its existing `ai.openox.host.local` identity; affected
post-change build, storage and UI gates remain pending. Containment stays on.
The focused implementation now extends the original file owner with explicit
backend opt-in, whole-selection physical revision/SHA256 admission, one durable
checked-trash intent, no-overwrite rollback and exact scoped receipts. Native and
template backends explicitly refuse this Linux/web-only capability; their
sequential ordinary trash is not relabelled atomic. Six maintained LS-03 cases
exercise real valid deletion, the exact new-UUID/hash replacement race, batch
conflict, scopes/limits/off modes, caller/cancel fences and actual I/O interruption,
restart and rollback. Receipt/protocol GREEN is not yet a UI or storage acceptance;
the existing containment remains until the normal Mac and genuine normal-package
upgrade gates complete.
Post-implementation invariant review adds two RED variants to those same LS-03
cases: present malformed/future receipt metadata must not become empty history,
and recovery must bind its candidate receipt/index to the exact original checked
intent before backend effects. The paired real-owner RED returns200 with a null
receipt map and accepts a mismatched pending receipt UUID. These require narrow
owner hardening and fresh shared/Mac/package-compatibility gates; prior successful
valid-state race, UI and storage evidence retains its original source scope.
The narrow hardening now refuses malformed/future new receipt metadata and checks
the exact candidate/ordered-target/null-index recovery invariant before effects.
Refused-input receipts remain readable without granting file authority. Current
web deletion requires strict capability/version plus per-row proof, validates the
whole committed receipt, and offers only readonly proof after an unknown result;
unsupported old Hosts stay disabled without path fallback. Local success feedback
belongs to the current Library caller, not a global Saved/unchecked-success toast.
Fresh final owner/native/package and tiny current-image gates remain required.
Final owner repair runtime `c1760b19` passes27 focused maintained cases/963
assertions, normal lint/six types/build, the native bundle check and five actual
native graphs. The genuine normal macOS `host` target compiles with
`ai.openox.host.local` and fresh owner resources; only this repair's iOS build
remains expressly deferred/unverified. Native/template checked removal is
explicitly unsupported, not sequential-trash atomicity.
Actual immutable normal8e247397 writes → clean normalc1760b19 upgrade/ordinary
and checked writes → interruption/rollback/relaunch/after-snapshot reads pass331
checks/four rows/four exact receipts, preserving original authority and browser
data without model calls. Current EN/ZH and actual old-Host UI pass203 checks;
all23 selected tiny images are actually viewed with unrounded contrast. The
five original atomic Library IDs now have matching owner/race/proof/viewer GREEN,
not containment-only acceptance. Old Hosts fail closed with no path fallback.
Evidence is `muse-library-atomic-owner-handoff.json`; original C2a/C2aR reports
stay frozen, and the separate C2b leaf/System-initial-no-items obligations,
broader Library/Muse, native UI/glyph/physical/provider/charts and V95 remain open.

UX-C2b freezes exactly50 original UX-C `space-settings.ts` IDs plus the two
remaining Library leaf/System-initial-no-items IDs in private
`muse-ui-c2b-plan.json`; eight historical A-dependent passes are not new coverage.
Its targeted SP-01–06 / UX-ST-02–05/07–08 workflows retain original placement,
public notes/checklist grants/CAS, selected connector proof and ScheduleStore
owners. No private source expansion, new queue or native/storage change is planned.
Actual paired RED at clean `f4abf46e` reproduces two placement-caller defects:
after a successful save, a second save sends the stale revision and receives409;
editing after that save then closes without the required discard confirmation.
Both tiny original-CSS screenshots were actually viewed. Evidence is
`muse-ui-c2b/red-core-1794788288922-c28cfed6/result.json`.
This checkpoint precedes the surgical UI fix; matching GREEN and all focused
source/protocol/native-input/viewer gates remain pending. The accepted native
comparison baseline is atomic runtime `c1760b19`, not its older predecessor.
The same unchanged placement caller also reproduces dependent-control RED:
save unlock incorrectly enables the IANA field while Always visible remains on.
The six-check confirmation is `muse-ui-c2b/red-core-1794788341962-d918986b`;
no production edit preceded this additional tightly coupled observation.
The narrow placement fix keeps the current owner revision and a live post-save
dirty baseline, while retaining Always-visible field availability on unlock.
Matching paired placement17 and notes19 checks pass; normal lint/six types/build
pass. The focused owner packet currently has17 pass/one existing SP unavailable
read failure (400 instead of503); no backend/native source has changed in C2b.
Separate actual revoke RED names no selected file in its confirmation:
`muse-ui-c2b/red-revoke-red-1794788577358-f19d9c6c` records10 checks/one failure,
and its unchanged-CSS dialog was actually viewed. Source-scoped confirmation
repair and the unavailable-read investigation remain pending at this checkpoint.
Revoke consent now names its actual original public JSON path (or retained file
identity); the paired16-check grant/revoke workflow and selected-connector15,
bound-update7, empty/readonly6 and real I/O4 checks pass. Normal source gates and
five accepted native graphs pass again, with no native input or storage change.
Actual chmod000 notes-read RED is now rendered and viewed:
`muse-ui-c2b/red-unavailable-red-1794788823573-13d05825` returns400 and exposes a
raw Host filesystem path instead of a recoverable logical-source503. The existing
SP-05 protocol reproduces the same pre-C2b backend defect. Its read-only Linux
route error classification remains unfixed at this checkpoint.
The read-only Linux Library/Space boundary now maps only actual EACCES/EPERM
GET failures to the existing localized logical-source503 and logs only the error
code; mutation/unknown semantics and all original file owners remain unchanged.
The extended existing SP-05 case covers data/resources/list reads; the focused
18-case owner packet passes415 assertions. The same actual chmod000 UI GREEN
is viewed, normal lint/six types/build pass, and five actual native graphs remain
identical to accepted `c1760b19`. No native compile or storage rewrite is claimed.
Separate caller-scope RED is now frozen before its repair:
`muse-ui-c2b/red-discard-scope-red-1794789227097-ff8178d2` has two actual failures:
placement and notes discard both show generic text without naming their original
Space/public source. Both exact caller dialogs were actually viewed. The coarse
checkbox hypothesis was rejected: the real touch tap outside its20px native glyph
successfully toggles within the44px target; no speculative pixel fix was made.
Discard now identifies the original Space or public notes path in all five
close/tab/reload callers. Actual EN/dark, ZH/light/compact and EN/light paired
GREEN dialogs were viewed; placement35, notes/context30 and connector28 focused
checks pass. Normal lint/build/six types and all30 selected maintained
workspace/services/browser/web cases (726 assertions) pass; native graphs are
unchanged. Two tightly coupled read-feedback corrections remain RED before edits:
the new shared Library GET error mislabels an ordinary public document as Space
data (`muse-ui-c2b/red-read-scope-red-1794789618641-6cf33ba8`), and actual ZH
transport failure still displays untranslated browser text
(`muse-ui-c2b/red-read-copy-red-1794789672454-9ae11754`). Neither is empty/success.
The shared read error now names the original source without inventing a Space
binding, with native EN/ZH copy; caller-local transport errors reuse the existing
Muse read-failure/retry helper. Actual shared-document, manager and inaccessible
notes GREEN states were viewed in EN/dark and ZH/light/compact, with exact
unrounded contrast. The fresh original unavailable-read protocol passes20
assertions; it overlaps, and is not added as a new semantic case to, the earlier
30-case/726-assertion protocol packet. Normal lint/six types/build and five actual
accepted native graphs pass again. Final exact-ID/viewer/cleanup reduction remains
the C2b handoff gate, not a claim that the broader product is finished.
Actual viewer review rejects the initially functional-only ZH update captures:
original schedule row/detail errors bypass localization, and real per-span status
text is below4.5 (paused3.260528410471992; running/active2.717892242550473).
The improved same paired selector reproduces these exact rendered RED conditions
at clean `7102f2b6`: `muse-ui-c2b/red-updates-1794790085628-63ab6f7f`.
Earlier execution labels remain immutable and are not visual passes. The next
repair is confined to Muse schedule row/detail presentation and native copy;
original ScheduleStore/error/permission/commit owners and off behavior stay fixed.
Muse schedule rows/details now render original errors through native copy and
use existing text tokens for actual status text. Matching ZH update17/shared9
and personal-on/Muse-off5 checks pass; current permission/source-proof images
were viewed. Normal source/native-input gates pass. The EN/dark dependency gate
then finds one additional real text defect in the same original detail:
Delete schedule is4.06677370182974 on its actual card, not4.5. Its current tiny
image was viewed and rejected (`green-updates-1794790256468-ced5f71e`); its
execution label is not a visual pass. This RED precedes the narrow detail fix.
The exact dark detail now measures5.09377131524453 and its current tiny image
is viewed; final EN update14, both-off/Personal-off genuine owned relaunch6 each,
current ZH connector28 and original code/grant/reload/keyboard22 checks pass.
The final compact-date boundary probe catches a separate exact form defect:
native174px date inputs overflow their150px labeled cells. Actual
`muse-ui-c2b/red-baseline-1794790865715-e2d48f2a` geometry and diagnostic pixels
are retained before correction; its overheight whole-form locator capture is
diagnostic, not accepted layout evidence. No owner/schema/execution fix is needed.
The native date overflow is now corrected with Muse-only `min-width:0` on the
existing paired fields, retaining the original two-column layout and desktop
geometry. Matching real compact boundary5 and affected placement35 checks pass;
the complete original-CSS date window is actually viewed with both calendar
controls inside their cells. Normal lint/build/six types and five actual accepted
native graphs pass. All production changes in C2b remain Linux/web presentation
or GET-only error classification; final exact-ID/viewer/cleanup manifests follow.
Viewer-accounting correction:25 early image-open responses explicitly withheld
their images. Earlier checkpoint wording that called those attempts reviewed is
withdrawn, not silently relabelled; `muse-ui-c2b-viewer-corrections.json` identifies
their exact paths/hashes. Only later actual image deliveries can accept cases.
Current actual ZH manager peer-conflict pixels also expose one missing native
Host-message translation; the exact paired seven-check RED is
`muse-ui-c2b/red-peer-copy-red-1794791307748-7b3d47a9`, before its dictionary fix.
The exact peer message now uses native ZH revision/recovery copy. Matching
seven-check GREEN and its actually delivered current image pass; normal
lint/build/six types and accepted native input/output graphs pass again.
Final accounting uses the corrected actual-delivery ledger, never the withheld
attempts or rejected functional-only captures, and retains exact original IDs.
UX-C2b closes exactly52 original IDs:51 pass/one source-proven System-initial-empty
N/A. Eight historical A passes are revalidation, not new coverage; new coverage
is43 passes/one N/A. The five earlier atomic passes enter the global ID overlay
only. Corrected actual viewer evidence is67 deliveries (59 accepted/seven
rejected/one diagnostic),1,250,220 encoded bytes;25 withheld attempts stay
explicitly unreviewed at those attempts. Global2149 IDs reduce to569 pass,
971 planned,597 blocked and12 N/A, not a visual score or all-Muse completion.
Complete evidence is `muse-ui-state-ux-c2b-results.json`; compact owner handoff is
`muse-ui-space-settings-handoff.json`. Original owners/atomic guard/epochs and
protected old310 Preview remain unchanged; no new native inputs, native compile,
storage-matrix, charts or V95 claim. C3 fileViewer/legacyFiles74 and D–I remain open.

## Muse Feed / Ideas packet FI

Double-gated Linux semantic objects and explicit generation reuse the original conversation/model/file/approval owners. Page reads never generate; sources are model-provided unless independently checked. Publication, saved content, model completion and owner Love/dismissal remain separate. No extra runtime, background inference, external image tracking, cloned news or fixture data in the user preview.

| ID | Actions | Required result |
| --- | --- | --- |
| FI-01 | Feed prompt read/edit/stale revision/restart | Real saved prompt, no inference or silent overwrite |
| FI-01a | Alter a successful rich Feed acknowledgement and fail a check | Retain the draft and check the exact next revision without another write. No cached confirmation. |
| FI-01b | Interrupt before saving or replace the prompt on a peer, even with identical text later | Require another explicit Save after an unchanged read. Cancel or deliberately reload a conflict. |
| FI-01c | Open the editor on a desktop, a narrow touch screen and the paired app | Named multiline input, inset errors, reachable actions and no change to the non-rich flow. |
| FI-01d | Edit above a short visual viewport with safe areas and in Mac layout; interrupt a check after an earlier live read | Both actions remain visible. Recover from a failed check without accepting a stale device or page response. |
| FI-02 | Explicit generation, same-key replay/concurrency/missing model/lost response | One original Side/dispatch, Main unchanged, current intent and uncertainty inspectable |
| FI-03 | Typed approved publication/deny/block/temp/off, empty batch/dedup/URL/image binding | Real receipts, local owner choices retained, sources not self-certified, no scope widening |
| FI-04 | Failed/cancelled/incomplete/interrupted generation and restart | Existing conversation truth, no-update differs from no-publication/error, no automatic resubmit |
| FI-05 | Feed CRUD/Love/discussion/recovery through normal navigation | Persistent objects and protected contextual draft/background |
| FI-06 | Ideas generation/dismiss/restore/delegation/return | Real lifecycle, no generation on read or automatic task/goal creation |
| FI-07 | Related Main/Library/Goal/schedule/approval/pager packet | Preserve prior behavior and native/legacy gates |
| FI-08 | Both pages and contexts in locale/theme/size variants | Actual rendered viewer review and reference-derived public comparison, not whole-page V95 |
| FI-09 | Actual predecessor/current ordinary writes/second launch | Original data/auth preserved; new records/receipts survive without model replay |

Use the maintained workspace protocol, actual predecessor templates and isolated viewer evidence. Real-provider quality and unmatched/physical/native variants remain explicit gates.

## Muse Agent Identity / approval history packet IA

Double-gated Linux Agent metadata and actual SOUL/file context remain separate
from Workspace/MEMORY. Trusted approval receipts describe decisions, not model
claims, Allow-rule history or completed executions. Keep policy format2.

| ID | Actions | Required result |
| --- | --- | --- |
| IA-01 | Agent name/avatar owner reference/edit/move/conflict/restart | Workspace and MEMORY unchanged; original artifact ownership retained |
| IA-02 | SOUL missing/create/CAS/uncertain write/Main/Side/off context | No implicit file creation, real original-owner text and actual prompt effect |
| IA-03 | Typed Ask/deny/block/temporary/off | Same data and actual gate, no implicit private access |
| IA-04 | Approve/Always/policy allow/deny/cancel/block and old rules | Trusted minimal decision receipts, no secret args or retroactive history |
| IA-05 | Failed/corrupt/full audit storage and restart | No success-shaped execution grant or empty replacement, existing policy retained |
| IA-06 | Agent tabs/edit/SOUL/avatar/history details/recovery/peer updates | Rendered protected forms and accurate decision meaning |
| IA-07 | Locale/theme/size/reference and dependent workspace packets | Actual viewer review and bounded public comparison, not whole V95 |
| IA-08 | Actual predecessor/current normal writes/second launch | Original data/auth/policies and new receipts preserved |

Reuse the maintained workspace protocol, prior storage templates and original
file/prompt/approval paths. Do not substitute external accounts, copied avatars
or fixture/user data for actual acceptance.

Bounded IA implementation is GREEN on b055a3cd: five IA owner cases/143
assertions; the 14-case Muse owner packet/470 plus prerequisite-aware
workspace11/509, service10/169 and Browser8/177 pass (43 selected cases/1,325
assertions, not the full product suite). The committed actual UI packet passes
12 workflows/132 explicit checks, 32 settled EN/ZH×theme×size captures and all
seven dependent UI modes. It checks real Main/Side prompt facts, original
avatar/SOUL/MEMORY, stale/unknown recovery, actual approval and sandboxed-page
receipts, readonly peer refresh and visible continuation failures.

IA-08 passes with the immutable actual145fd109 snapshot, ordinary current
writes/decisions and a second launch; original stopped encoded device records,
data and format2 policy fields are preserved. Private source-stamped evidence:
`agent-result.json`, four Agent contact sheets, `agent-reference-geometry.json`
and `muse-agent-compat/result.json`. Seven measured public regions are within
2 CSS px; this is not image-level95% or formal whole-product V95 (still0).

Not-run limits: selectively unwritable audit I/O cannot be safely isolated from
conversation SQLite in this lane; full/corrupt/no-reset failures are exercised.
Native/physical/downgrade, real-provider/persona quality and24-hour operation
are not certified. No native/shared-core source changed; the 751-input native
bundle bytes remain identical. The protected145fd109 preview was not upgraded.

## Muse chat / Agent attention packet NT

Keep the version1 `ox.notifications` owner, original Main/Side conversations,
conversation-read owner and Push delivery semantics. No standalone Muse Inbox,
new bell, notice store or inferred conversation ownership.

| ID | Actions | Required result |
| --- | --- | --- |
| NT-01 | Counts/target metadata, malformed and mismatched reads, either gate off | Canonical same-Host safe-integer targets only; counts omit titles/bodies; atomic owner validation |
| NT-02 | Foreground chat refresh, hidden/offline/unfocused, held render and newer notice | Snapshot IDs before fresh view; read only after the same eligible chat actually renders; unseen notices remain |
| NT-03 | Two clients/SSE, repeat/restart/revoke and lost read response | Shared idempotent readAt; no hidden mutation replay; exact notice-ID popup cleanup |
| NT-04 | Agent Activity, old unlinked Todo/watch, detail/source deletion and failures | Real record detail and delivery/unknown/cancelled states; explicit recovery; no recreated sources |
| NT-05 | Old Inbox deep links, Main/Side drafts/attachments, Settings and workbench return | Muse compatibility through Agent/detail, legacy off unchanged; original controller and unsent context retained |
| NT-06 | EN/ZH × light/dark × desktop/compact and dependent UI packets | Settled rendered viewer review, usable focus/controls; not physical Push or whole-product V95 |
| NT-07 | Immutable actual predecessor, ordinary notice/read operations, second launch | Original data, stopped encoded authorization and delivery semantics preserved without replay |

Bounded NT source is GREEN at `1c9faec9`, after actual protocol/rendered RED
and local checkpoint `4ad37752`. Three maintained NT cases plus the original
PN read case pass the focused4-case/100-assertion packet. The final
dependency-aware selection passes35 cases/1,001 assertions across Muse,
personal notifications, Push and original Host boundaries; this is not the
full product suite.

The committed real-browser attention packet passes14 workflows/87 explicit
checks and43 captures, including actual hidden-mid-render and genuinely
visible-unfocused windows, offline/reconnect, late snapshots, read uncertainty,
two paired clients/SSE/restart/revocation, old unlinked/deleted sources and
preserved drafts/attachments/workbench DOM. All eight existing browser modes
also pass. Eight EN/ZH×theme×size variants include Activity/detail/chat; all
43 full-frame captures were reviewed through unmasked contact sheets.

NT-07 passes the immutable actual145fd109 snapshot, ordinary old/new notice
reads and reminder writes, and a second normal launch. Original stopped
encoded device records, policy bytes, old data and delivery/read values remain
intact. Lint/six TypeScript projects and the normal build pass; all five native
bundle input graphs/hashes are unchanged, so no native build exception is used.
Private evidence: `muse-attention-ui/result.json`, its viewer manifest,
`muse-attention-compat/result.json` and source-review/native-boundary reports.

Browser service-worker popup checks are not physical Push certification.
Native/device, external provider/source, downgrade,24-hour and formal whole
V95 remain unclaimed (V95=0). The protected145fd109 preview was not upgraded;
its read-only health check remains OK. No next independent feature was started.

## Muse Secure store packet SS (V2 contract)

SS is the double-gated Linux/web website Passwords slice, not a rename of the
generic Secrets editor. Its only credential owner is the original `Secrets`
in `vm/state/secrets.json`, version1. No native format, provider, Browser
authorization, model secret-read tool or second credential database is added.
Values remain plaintext JSON protected by the existing private directory,
0600 atomic-file writer and model-output isolation; this is not encryption
or Keychain certification.

| HTTP boundary | Concrete contract |
| --- | --- |
| `GET /api/passwords` | Paired owner, both gates; `{available:true,passwords:[{id,revision,site,connectedServices}]}`. `site` is only the normalized HTTP(S) origin, never a private path, username or password. Reads do not create objects. |
| `POST /api/passwords` | `{id,requestId,url,username,password}`; safe lowercase UUID object/request identities;201 only after original-owner commit. Key is `password.<id>`, type is `account`, with no implicit service binding. |
| `PATCH /api/passwords/<id>` | `{requestId,expectedRevision,confirm:true,url?,username?,password?}`. Empty/omitted fields retain original values. Explicit replacement confirmation and CAS are checked inside the original serial/atomic writer. |
| `DELETE /api/passwords/<id>` | `{requestId,expectedRevision,confirm:true}`; confirmed CAS deletion removes original bindings and retains request receipts. Cancel sends no mutation. |
| `GET /api/passwords/requests/<requestId>` | Read-only original-owner proof queued behind pending writes. `{outcome,receipt,password}`; outcome is `committed`, `superseded`, `deleted` or `unconfirmed`. Absence is not rollback proof. |
| Receipt replay | Matching object/action/base revision returns the original receipt and current proof without another write, including after edit/deletion. Every mutation reply explicitly declares `replayed` and `inputApplied`; a replay has `inputApplied:false` and is not proof that newly supplied fields were saved. Fresh writes alone have `inputApplied:true`. Reuse for another identity/action/base revision conflicts. Deleted object IDs cannot be recreated. No input hash, secret or raw form intent is in receipts, logs, SSE or responses. |
| Refusal |400 fixed validation/confirmation errors;401 unpaired;403 foreign/opaque origin;404 either gate off/absent object;409 stale/reused identity;413 request size;507 full owner;503 invalid/unavailable/externally changed storage or failed atomic write. Unknown transport outcome never automatically replays a mutation. |

Optional persisted metadata is `entry.website:{id,revision}` and
`websiteRequests:[{requestId,id,operation,expectedRevision,revision}]` in the
same version1 file. Full URL, username and password exist only in `entry.value`;
website display names are safe origins. Original generic/typed/API writers
preserve the URL and advance affected website revisions, including binding
changes, inside the same serialized update. Old entries/bindings and off-mode
legacy load semantics remain unchanged; disabling retains optional metadata.

New request limit is8KiB; URL2048 UTF-8 bytes, origin256, username512,
password4096; URL credentials, non-HTTP(S), whitespace/control characters,
all query strings and fragments are refused without echo. Owner limits are
500 website objects,2,000 total entries,5,000 retained request receipts and
40MiB encoded file; no pruning or empty fallback. Existing flat secret values
retain the original16KiB bound. Gated invalid/future/oversized files are retained
and isolate Secrets rather than preventing the normal workspace from opening.
Explicit read retry may recover a repaired unavailable file; a live external
state change requires normal Host restart rather than overwriting another writer.

| ID | Setup → actions | Required owner / rendered result and dependencies |
| --- | --- | --- |
| SS-01 | Real original generic/API credentials → website add, metadata/model reads, edit, restart and confirmed delete | One original owner; typed/API bindings preserved; no values in browser list/model/logs/audit/SSE; saving starts no model or site execution. Original typed/API/permissions cases are prerequisites for their shared packet. |
| SS-02 | Invalid/oversized/credential-bearing URL, empty input, confirmation refusal, unpaired/foreign/opaque origin and single/off gates; corrupt/future/full file and actual private-directory I/O denial | Fixed actionable refusal before write; old bytes survive, no success-shaped empty list, no hidden dispatch. Actual I/O injection is distinguished from mocked HTTP unavailable states. |
| SS-03 | Two clients, stale generic/typed/API edits, repeated IDs, committed lost response, deletion then late replay | Serial CAS and durable receipt proof prevent overwrite/duplication/resurrection; unknown is separate from saved and absence is not rollback. |
| SS-04 | Paired normal Settings entry → Passwords/Add, URL/Username/Password, show only entered text, cancel/save/edit/replace/delete confirmation, validation/retry, unavailable/retry, peer conflict, lost commit proof, tab/close/late response | Actual rendered state/focus and original records agree. Active forms/action errors survive SSE; leaving clears inputs and late responses cannot replace another page or emit an obsolete Saved toast. Advanced generic/API entry remains available. |
| SS-05 | UI09/29 dark EN800×600/224px navigation; supported light/ZH/compact; actual310eb664 writer → current ordinary writes → second launch | Reference-observed geometry/state reviewed; private/redacted rows and unobserved edit/delete/error variants are reference-blocked. Original secrets/API bindings, files/conversations/goals/discovery/identity/notices/settings and stopped encoded authorization survive. |

Page states are loading, empty/populated Passwords, add/edit, pending,
validation/write failure, stale conflict, unknown submission/read verification,
owner unavailable/retry and advanced compatibility. No stored secret value is
read into an editor; blank edit controls explicitly keep saved fields.
The UI never labels a mutation replay as a fresh save: it requires the
explicit applied-input acknowledgment or performs separate read-only proof.
Replay intentionally ignores new fields rather than adding a password-guess
oracle, value digest or retained historical credential copy.
Unresolved UI recovery retains only the bounded object/request UUIDs,
operation and base revision in origin/Host/Profile-scoped sessionStorage.
Same-tab reload restores the read-verification action, not a credential draft
or mutation replay. Values never enter that record; known refusal or verified
proof clears it. Disabling Muse neither initializes nor replays this metadata.
Reference coverage is UI09 Passwords header/intro/Add and UI29 three-row form,
show-entered control and Cancel/Add. Freeze component bounds before comparison;
DOM presence/background pixels are not formal95%. Until legitimate per-state
foreground comparison runs, formal V95 is0.

SS Linux/web source is verified through `b2bca233`, with reachable main RED
checkpoints `54d3aa38` (owner), `062be426` (live read failure), `9f15ea7b`
(applied-input versus replay) and `bb70ca56` (rendered reload recovery).
The exact4-case owner packet passes274 assertions; the dependency-aware
typed/API/page/permission/Main/Identity/audit selection passes17 cases/1,371.
Lint/six TypeScript projects and normal build pass; all five native bundle
input/output hashes and native project/lock inputs are unchanged.

Clean-source paired rendered SS passes11 workflows/200 explicit checks and
42 source-stamped captures. All42 were directly reviewed through six unmasked
contact sheets and critical full frames. The actual UI29 password-column,
Cancel/Add-height and empty-Add defects were reproduced and corrected.
Frozen public card/three-input geometry differs by at most1 CSS pixel, not
formal95%. Original Settings/off/Main-Side rendered packets also pass.

SS-05 passes the actual normal-packaged clean310eb664 writer, its immutable
before snapshot, current website/generic/API/file and ordinary-off writes,
and a second current launch:303 checks,3 original Secret entries/1 binding
and3 complete stopped device records. Older populated Feed/Ideas/choices/image
data came from the retained immutable FI fixture;310eb664 itself wrote the
typed/API/Goal/identity/prompt data used for the credential upgrade baseline.
No current serializer or live lastSeen cache substitutes for that evidence.

Private evidence is in session `files/muse-secure-store-ui`,
`muse-secure-store-dependent`, `muse-secure-store-compat` and
`muse-secure-store-handoff.json`. Actual failures cover live/private-file read
denial, directory write denial, corrupt/future files and full500/5,000 bounds.
ENOSPC, failed rename/power loss, native/physical, encryption/Keychain, real
account/model, full-resource and formal V95 remain unrun/unclaimed (V95=0).
The installed310eb664 preview/data/auth/origin were not modified or promoted;
the parent Muse program continues with Data controls/Connectors/Permissions.

## Upstream compatibility packet UP

November 12 integration freezes fork `97f8b705` and upstream `ziyzhu/openox` `5bd54b97`. Keep the fork's local-first Host trust, explicit remote workspace routing, console-only lifecycle and verified Linux capabilities. No owner working Profile, live Mac manager, Spark/MyGPT, real provider or external account is an integration fixture. A clean textual merge is not a compatibility pass.

| ID | Surface / actions | Required result and invariant |
| --- | --- | --- |
| UP-01 | CLI validates/imports repository metadata containing synthetic throwing JavaScript | Validation never executes repository JavaScript; malformed metadata and missing required files remain explicit failures |
| UP-02 | Linux Pi1.5.2 SQLite writes and streamed/committed conversation projection, tools, retry/cancel/restart | Counted writes return real affected-row counts; view projection preserves committed history/live deltas, no duplicate past thinking or silent submission replay; verified Linux functions remain available |
| UP-03 | Isolated pinned1.3.0 predecessor storage opens in merged1.5.2, then restarts | Synthetic history/memory/attachments/schedules and authorization survive; no owner-data migration or unsupported rollback claim |
| UP-04 | Services/Secrets manual login, references, session/page/frame routing and approval policy; Browser snapshots, incremental capture/filtering and bounded body shapes | Shared contracts match actual Linux/native implementation; no plaintext credential exposure, silently ignored targeting/filter arguments or unsupported sign-in reported as success; stale capture cursors fail, omitted frame coverage stays visible and human completion is never inferred |
| UP-05 | Native Host picker/settings, saved legacy selection, trusted LAN/outside entry and failure | Preserve CA identity, per-origin WebKit data, explicit workspace routing and embedded fallback rules; no silent trust downgrade or lost route settings |
| UP-06 | Native conversation/composer, service handoff/credential screens and changed native-only visualization | Both targets build; representative light/dark Simulator renders and actual interactions reviewed using normal app identity and a claimed existing pool device; non-native presentation limits stay explicit |
| UP-07 | Mac package default console, start/stop, HTTPS QR/local entry, revoke and client/data retention | Existing PA/HL/CN packets remain passing with merged resources; localhost alone never grants management; no unexpected Host/model work or external-worker control |

Record before/after call paths, dependency/resource changes, storage compatibility, actual native launches/Mock turns and build/test evidence outside Git. Source publication or any live-service upgrade requires reviewed author approval after these checks; upstream version numbers and release notes are not deployment authority.

## Native workspace app packet NA

`apps/native` builds one iPhone and Mac app around the selected Host's own web workspace; the workspace pages are not reimplemented. Web hooks that only apply inside the app need `OPENOX_NATIVE_APPS`. Use isolated Hosts with scripted models, the normal `com.openox.agent` identity and a claimed pool Simulator; never the owner's Host data.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| NA-01 | Fresh install on iPhone and Mac | Welcome lists the ways in; no Host contacted and no clipboard read before the user acts |
| NA-02 | Paste a fresh invitation; Pair on the Host's own page; relaunch | Code filled in, one new device on the Host, workspace opens; relaunch opens signed in without pairing again |
| NA-03 | QR code from a picture or camera; a non-OpenOx QR; an expired code | Valid code pairs as NA-02; other QR codes are refused in the app; expired codes show the Host's own refusal and add no device |
| NA-04 | Send, Stop, attach, voice, download, external link, dialog | Same results as Safari on the same Host; other sites open in the default browser; downloads reach Downloads or the share sheet |
| NA-05 | Two Hosts; switch; remove one from the app | Separate website data per Host; removal clears only that Host's app data and leaves the device on the Host until revoked there |
| NA-06/07 | Host stopped, then restarted; device revoked on the Host | Plain unreachable state with Try again and Switch Host and no other Host's content; recovery without pairing again; revoked app sees only the pairing page |
| NA-08/09 | Mac: Start the Host on this Mac; close/quit; reopen; Stop (cancel, confirm); Start | Bundled runtime signs in as This Mac (Host) through the Host's own one-use link (no browser tab, no new device); Host survives quit with the same PID, reattaches, stops only after confirmation, keeps data and sign-in |
| NA-10/12 | Mac: Host started outside the app; console Open workspace | Shown as running, no second Host; console opens in the app and its one-use link signs in the main window; nothing opens in a browser |
| NA-11/13 | Mac: Pair a Phone; port already used by another process | Console pairing QR pairs the iPhone app; a busy port shows a plain error and nothing is started or stopped |
| NA-14/15 | Flag on/off, inside the app and in a browser | With the flag inside the app: Switch computer calls the native Hosts sheet and notifications name the app; a browser, or the app without the flag, is unchanged |
| NA-18/20 | Flag on; Pair a device opened on the Host computer (127.0.0.1) with a public tailnet address, then with none | The QR code holds the phone-usable address, never 127.0.0.1, with app-first steps (get the app, reach this computer, scan in the app); with no usable address, no QR and the Tailscale setup instead. Flag off: the code only, as before |
| NA-19/21/26 | Flag on/off; home-network address; Settings and the Host console | The code keeps `?host=&ca=`; step 2 says the same Wi-Fi with an "only on the same Wi-Fi" note and Set up Tailscale (exact `serve --bg <port>` command, Copy). Flag off: the old console note |
| NA-22 | `#/pair/<code>` in iPhone Safari, a desktop browser and inside the app | The TestFlight hint appears only in iPhone Safari with the flag on |
| NA-23/28 | iPhone and Mac app: unreachable `*.ts.net`, private-IP and other addresses; Welcome | Help for that route with Try Again (and Get Tailscale for tailnet); home help says to use Tailscale away from home; nothing added |
| NA-25/27 | Flag on, no `--url`; Tailscale Serve forwards to the Host's port | The Host reads `tailscale serve status --json` read-only and uses that `https://…ts.net` address; Settings "Use anywhere" and Pair a device follow it after reopening; nothing is written to Tailscale |
| NA-29 | End to end: isolated `--local-network` Host, scripted model, Simulator app | QR photo → pinned-CA probe → pair → chat reply; Settings Use anywhere sheet and Switch computer; Host stopped → Can't reach with home help → restarted → Try Again restores the workspace; Safari hint |
| NA-30 | iPhone and Mac app: an invitation or saved Host that can't be reached (a `*.ts.net` name that isn't found, a home address, nothing listening, no network) | A title naming the fix in plain words, one line on why, numbered steps naming the button each needs (Get Tailscale as its own button), Try Again and the address. Continue and the raw network error are hidden while the steps show; the saved Host's Can't reach screen has the same steps. English and Chinese |

## Execution record

NA-01–15 (2026-12-02) pass on the code committed as `a6428cf7`. They ran on Simulator `ox-1` (iOS 26.2, driven by idb) and on the Mac (Xcode 26.2), against isolated `serve --console` Hosts with a scripted model, isolated Mac Host homes and app state; screenshots were reviewed. The QR photo, a non-OpenOx QR and an expired code pass; the live camera needs a physical iPhone. The NA-14/15 protocol test passes, as do the related Settings/notifications/local-entry/CE 12/12, pairing 13/13 and web 7/7 suites. Moving the owner's Host into the installed app found a sign-in race: the Host's one-use link could arrive before the app waited for it. `9073788f` fixes it, and the owner's Start then signed in with data, devices and the tailnet address unchanged.

A code review then found four more defects, fixed in the next commit:

- A start interrupted by closing the window or switching Host could leave a booting Host behind and spawn a second one on the same data.
- A popup took over the main view's `openoxNative` handler.
- Host Console and Pair a Phone did nothing while the main window was closed.
- The bundled Bun notice held Bun's help text.

The 20 s sign-in timer is also tied to each attempt. These fixes were checked in an isolated copy: bundle ID `com.openox.agent.qa`, Host on port 9877, its start delayed by 5 s.

- Closing and reopening the window during start keeps one Host process and signs in.
- Start from the Host menu on the stopped screen returns to the workspace.
- After a popup opens and closes, `showHosts()` still opens Hosts.
- The console opens from the menu and from an incoming link with no window open.

The console's Open workspace sign-in (NA-10/12) was not re-run after these fixes. Physical-iPhone install, APNs and Developer ID distribution are not covered.

NA-18–27 and NA-29 (phone connection, 2026-12-02) pass on branch `phone-connect`, and NA-28 passes in the iPhone app and, after the update, in the owner's Mac app (driven by accessibility actions): Tailscale help with Try Again and Get Tailscale, and home-network help. Protocol tests NA-14/15, NA-18/20/22 and NA-25/27 pass, as do the NA-21/26 console test and the pairing suite (14/14). Lint shows only the base's 10 typecheck errors, and iOS and macOS both build. NA-29 ran on Simulator `ox-1` (idb) against an isolated `--local-network` Host on port 9881 with a scripted model. The Simulator's Vision barcode detector failed with "Could not create inference context", so the QR reader now falls back to `VNDetectBarcodesRequestRevision1`. The NA-24 screenshots (English and Chinese, light and dark, web and app) were reviewed. Review changes:
- Tailscale step 1 now says "the computer running OpenOx", because the sheet also opens on the phone.
- The console's Copy pill was invisible on the dialog surface and now has a visible pill.

A code review before the commit found two defects, both only with the flag on, and one regression test now covers both:
- A Tailscale command that exists but can't run threw on spawn, which could stop the Host from starting and make Settings › Host and connections fail.
- Any configured `--url` showed as "On Tailscale" and hid the setup steps. Now only a tailnet address counts as on Tailscale; another address reads "Through <address>" and keeps the steps.

Get Tailscale opens the App Store link, which the Simulator cannot show. The live camera and a physical iPhone over Tailscale are not covered here.

The owner's Mac check also found two defects, fixed with regression tests:
- **Host menu with the window closed** (`45fa6862`, Mac only): Connect to Another Host…, Manage Hosts… and Switch Host did nothing while the main window was closed. They now open it first.
- **Saves from This Mac** (`7e17dc71`, shared Host): saves from This Mac (Host), whose device ID is `local-host`, could not be read back.
  - **Message actions:** a reaction or quoted reply turned the whole conversation into a 503. The owner's Main chat hit this.
  - **Connector requests:** `services.json` failed to load.

  Both now accept `local-host`. The new MR-02 and CN-03 cases fail without the fix; MR passes 14/14 and CN 16/16.

**Mac app first run (2026-12-03, 0046 and 0048):** a Debug build with the QA bundle ID, an isolated home and data on port 9892, the owner's gates, and the real Gemini 3.8 Flash through a temporary credential copy (deleted afterwards).
- **Flow:** welcome → Start the Host on This Mac → the first-run sheet → Add a model → a real answer to a question → Pair a device in the Host console (no reachable address, so the Tailscale steps) → the Desktop page (Off, Turn on).
- **Driving:** the button's own action through DEBUG automation, because a locked Mac hides the window from Accessibility; the screens come from DEBUG snapshots.
- **Result:** 3/3 checks pass, and the screens are reviewed.
- **Fixed from the screens** (`68b0f057`):
  - in the app, the first-run sheet said "This browser is a window into it"; it now names the app (NA-14/15 checks the app, a browser, and the app without the flag);
  - the Tailscale guide's last step named "Pair a new device", which the Host console doesn't have; it now says to make a new pairing QR code (NA-25/27).
- **Test tooling** (`2e041389`, DEBUG builds only): web views keep rendering while macOS reports their window hidden, and snapshots include the web content. Before this, a locked Mac gave blank or stale web screens.

**Mac app joins another Host (2026-12-03, 0046 and 0051):** the QA build, with its own Host settings pointing at an unused port, and an isolated in-process Host on port 9895.
- **Flow:** welcome → the Paste Invitation Link sheet → the pairing-page link that the Host's QR code holds → the Host's pairing page inside the app, with the code filled in → Pair → the first-run sheet, which says "This app is a window into it" → Settings › Host and connections, with Switch computer.
- **Result:** 4/4 pass, and the screens are reviewed.
- **Test note:** native windows are composited only while a display is awake, so the run keeps one awake (`caffeinate -d`).

**Explicit steps when a Host can't be reached (2026-12-03, NA-30, 0047):** the owner scanned a pairing QR code with their iPhone and read only "address couldn't be found". Tailscale listed the iPhone, but it passed no traffic. The owner asked for the exact steps that fix it. The app now picks the cause from the network error and the address, and shows its steps above the link.
- **iPhone app** (Simulator `ox-1`, idb, an isolated in-process Host on port 9894): a `*.ts.net` name that isn't found (English light, Chinese dark), a home address, nothing listening on the port, and a saved Host that stopped (Can't reach <Host>). 27/27 pass, and Try Again keeps the steps while it checks.
- **Mac app** (QA build): the Tailscale case in English light and Chinese dark, and nothing listening. 24/24 pass. The window opened on another Space while the owner used the Mac, where accessibility can't list it, so the checks read the DEBUG snapshots with Vision text recognition.
- **Result:** the screens are reviewed. The offline and unknown-address cases have no run (no network fault was injected); a physical iPhone and the App Store page behind Get Tailscale are not covered.
- **Test tooling** (DEBUG builds only): snapshots include a sheet attached to the window, and `appearance/dark|light` sets the app's appearance.
- **The browser and the apps' web view (0048, behind `OPENOX_NATIVE_APPS`):** a request that fails at the network level while a page is open now names the fix for how this device reaches the Host, from the page's own address. CE-06 in `linux-host-workspace.test.ts` passes on 127.0.0.1, a `*.ts.net` origin and a `.local` origin (Chromium maps both to the test Host), and offline, at 1280 English light and 390 Chinese dark; it failed before the change. CE-01–05 pass, as do the NA cases. The screens are reviewed.

**After the code is used (2026-12-03, PD-01–04, 0047):** the owner asked that once a pairing QR code is used, the Host say so and offer to pair another device or close. With `OPENOX_NATIVE_APPS`:
- **Host:** each code has an id; `GET /api/devices/pairing/<id>` says waiting, used (naming the device), expired or replaced.
- **Pair a device dialog** (the Computer page, Settings and the Mac app's Host › Pair a Phone…): it checks its code every 1.5 s and turns into "<device> is connected" with Pair another device and Done. A newer or expired code offers New code.
- **Host console sheet:** the same connected state, with Pair another device and Done.
- **Tests:** PD-01 (protocol), PD-02 (Computer page, English 1280 light and Chinese 390 dark) and PD-03 (console, with and without the flag) failed before the change and now pass. PD-04 guards the gate-off dialog and passes on both. Also passing: the Computer page 8/8, the pairing suites (authorization 3/3, local entry 8/8, workspace entry 6/6), and the workspace NA cases with CE-06 (7/7).
- **Review:** the screens are reviewed. The console's secondary button blended into its sheet and now has its own fill.

FI controlled owner/UI/storage subsets pass through the current source candidate:7 protocol cases242 assertions, actual5-call paired Feed/Ideas publication/discussion/lifecycle/uncertainty/recovery,16 appearance states and reference-derived public geometry≤2px. Source prompt revision/action-error races were reproduced and fixed. Actual145fd109/current ordinary owner writes/image moves/second launch preserves old data/auth and repeats no model work. Existing MS/GO/MT/LS/off browser packets, lint/types/build pass. These are not independent source/model/personalization, native/physical/24-hour or whole-productV95 certification.

LS-01–08 controlled source subsets now pass:2 owner/tool cases109 assertions, real Library CRUD/classification/pagination/search/recovery/viewer/selection and8 appearance states, plus approved contextual execute generation with preserved Main draft/attachment, retained Space DOM and correctly scoped Goal refresh. Existing MS/GO/MT/off browser packets pass; actual145fd109 snapshot/current writes/second launch retains original objects and stopped authorization. Public UI22 geometry is within2 CSS px, not formal V95. The owner explicitly waived the current change's iOS build gate because normal ignored configuration is missing; macOS/lint/types/portable builds pass, iOS/native/physical/real-provider acceptance is not claimed. Private-data Space permissions/scheduled display and full Muse scope remain open.

MS/MT first UI slices are implemented through `6227a322`, not full Muse parity. Final clean-source paired-browser packets pass actual Main/Side/drafts/attachments/search, Agent keyboard/memory/schedule/SSE/read failure/retry, startup Main lookup/no-model, and Settings ordered11 sections/800x600/224px/preferences/true reload/advanced Back/device detail/read recovery/legal boundaries. Real off-gate UI and an older-capability response are distinguished. Sixteen locale/theme/size appearance captures and the combined review sheet were viewed; actual keyboard/header bugs have RED/GREEN fixes. Private source-stamped JSON evidence lives in session `files/muse-workspace-ui`. Other primary destinations and deep capabilities, peer-delete/offline/uncertain-send rendered variants, full V95, native/physical/real-provider/24-hour and installed promotion are not closed.

MU-01–05 foundation at `d3ba05c0`: two public-Host cases pass 57 assertions after executed RED; related legacy packet passes 8 cases / 241 assertions with the restart fixture's prerequisite selected. MU-06 has an actual clean `145fd109` packaged writer, changed normal startup/edits and stable second launch, with private before/after snapshots; scoped Linux conversation-role compatibility only. That foundation did not execute MU-07–08; subsequent rendered subsets are recorded separately above and do not close full V95. No real provider, native/physical, 24-hour or installed-upgrade result follows from the foundation.

UP-01/07 local integration evidence includes124 passing repository cases, both native builds, the real Linux and native1.3-to1.5 before/after/restart matrices,83 exact Native contracts, pinned offline HTML extraction parity,14 actual-Safari archive groups, the full76-state web inventory and a normal iPhone Simulator Safari pairing/send/revoke run. Native capture/field tests use settled layouts and real-duration touches; known WebDriver input and OCR-observer failures are tooling failures, not accepted application outcomes. Linux live-page guidance explicitly excludes Native automatic Done/Cancel follow-up behavior. Real accounts/models, physical radios/cellular, configured WAN/private-CA native entry and dirty-repository migration variants remain unexecuted in this packet; preserved source, portable checks and loopback fixtures do not imply those passes.

For PA-14, the inventory includes console list/Host/device/QR/revoke/authorization states; workspace first use, empty and populated conversation, Files, Schedules; Settings General, Host and connections, Models, Workspace, Devices and security, About, Permissions, Services, Repositories and Secrets; Workspace Memory/Skills and available item detail/overlay states. Record unavailable tools/providers as unavailable, not accepted functionality. Native app screens and the separate marketing website are outside this web-Host inventory.

Keep per-run case IDs and pass/fail/blocked/not-run results with source/build/device identities in private evidence. The current native Safari clipping repair and real `ox-1` iOS 26.2 pairing are recorded in `plans/linux-host.md`. Network-fault and cancellation/revocation results must be added after execution; real off-LAN/cellular and physical-radio coverage stay open until actually tested.

Maintained pairing files live in `.agents/skills/test/protocol/client-host/pairing/`: `authorization.test.ts` and `workspace-entry.test.ts` run in the existing protocol suite, `archive.ts` is the explicit packaged-runtime/UI packet, `connection-browser.ts` covers CN-04/05 transport-fault/retry UI and `native-safari.ts` adds actual Mac Safari when `--safari-driver` is supplied. `--workspace-pages` runs `workspace-pages.ts` and expands native checks to direct entry/reuse and readable skill/notification/release sheets. The old `apps/linux/scripts/mac-host-package-check.ts` command forwards to the canonical runner. Native iPhone HID screenshots and bounded manual/OCR exploratory runs remain private evidence, not portable CI or a second maintained implementation.

`--host-lifecycle` exercises the actual packaged Open Console entry without Host work and runs `lifecycle-browser.ts` against Chrome desktop and actual WebKit phone-touch. It covers controlled start/stop/cancel, occupied-port recovery, uncertain replies, offline revocation and valid-client cookie/history/draft/file survival; an authorized `--safari-driver` adds actual Mac Safari lifecycle buttons. The November 12 local packet passed 14 groups plus 121 repository cases; owner runtime publication/upgrade is a separate reviewed action.

The November 11 native iPhone packet exercised PA-03, cancelled/confirmed PA-07, CN-01, delayed CN-03, CN-06 and cold CN-02 with a controlled trusted fixture gateway. A stopped fixture endpoint supplies only an unavailable-route equivalent for CN-08. PA-01/06/09 and revoke/session refusal also have portable protocol coverage. The browser packet covers before-send loss, lost committed replies, cancel/confirm of a repeat and navigation during that confirmation. Real Internet-only outages, configured WAN access and physical radio/carrier changes remain blocked environment cases, not passed by the proxy or browser packet.

DP-05 narrow Chinese-copy RED on clean `06067020` (2026-11-14): private `bun muse-workspace-ui.ts --direct-protocols --zh-copy-red --headed` used the normal paired Host, zh-Hans/dark, 1285×736 CSS/DPR2 and actual database-description Range rectangles. The 399px description ended in two lines (46/2 non-space glyphs), the last `口。`; the rendered no-orphan assertion correctly exited 1 before any production edit. A temporary actual-element fit probe measured `PostgreSQL、MySQL、MongoDB、Redis、SQL Server 标准端口。` on one 370.055px line, then restored the original before capture/assertion. Exact proof: session `files/muse-direct-protocols-ui/zh-copy-red-1794704750448-b8531f50/zh-copy-result.json`. Zero model/provider calls; only the new owned Host/browser/cache were cleaned. This checkpoints the copy defect, not new runtime/package or V95 acceptance.

DP-05 narrow Chinese-copy GREEN: after RED checkpoint `7e3cfc0f`, only the Chinese `dpDatabaseBody` changed to the measured standard-port copy. Private `bun muse-workspace-ui.ts --direct-protocols --zh-copy --working-tree --headed` passed against that actual source: one 45-glyph line, 370.055/399px, no orphan or horizontal overflow. Proof: session `files/muse-direct-protocols-ui/zh-copy-green-1794704814834-ecf8f34e/zh-copy-result.json`; the complete native 750×36 after-crop was actually viewed, losslessly re-encoded to 6,748 encoded bytes (cumulative viewer payload 1,558,160 bytes, below 1.5MiB). Existing localization validation passed 3 catalogs/1,405 entries; `node node_modules/typescript/bin/tsc -p apps/linux/tsconfig.json --noEmit --incremental false` passed. Zero model/provider calls; exact new owned Host/browser/cache cleaned. Backend/native inputs remain unchanged. The earlier 39-check UI captures and 592-check packaged-upgrade proof retain their `9effe1d2` source/package identity; neither broad suite was rerun, no newer package was produced, and no promotion/full-V95 claim follows.

## Remote control packet RC (decisions 0049 and 0052)

`OPENOX_REMOTE_CONTROL` (default off): paired devices see and control every display of the Host Mac, and the Mac's own Desktop page previews them.
- **Bridge:** the OpenOx Mac app, connecting over loopback with a per-start secret.
- **Pages:** the L1 Desktop page, the agent panel's "Desktop and browsers" tab and Settings › Host and connections.
- **Clients:** browser, iPhone app and Mac app. Agent computer use (`OPENOX_COMPUTER_USE`) is a later packet.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| RC-01 | Gate off | No Desktop entry, card or row; `/api/computer*` and the bridge path return 404; no secret file |
| RC-02/03 | Gate on; no bridge, then bridge but off | Stream and input refused (409) without a capture request; only This Mac (Host) can turn it on or request permissions (403 for others) |
| RC-04/05 | On; a paired device opens Desktop and takes control | Capture runs only while watched, at the largest requested size. Frames arrive. Mouse, keys (⌘/⌥/⌃), text and scroll pass through. Phone touch: tap clicks, a long press right-clicks, a drag drags, two fingers scroll |
| RC-06/07/08 | Session open; revoke the device / Turn off / Stop at the Mac / lose the bridge | The stream ends with the matching reason. New calls are refused. The bridge stops capture, and the session end is logged |
| RC-09 | Bridge without or with a wrong secret, from a non-loopback address, or a second bridge | Refused; one bridge at a time |
| RC-10 | Bridge reports locked or a missing permission | Capture stops and the viewer shows the state; input is refused without Accessibility |
| RC-11 | Real bridge on the owner's Mac (owner grants Screen Recording and Accessibility) | Live screen and input in a test-owned window; the Mac shows "Controlled from …" with Stop |
| RC-12 | All screens | English and Chinese, light and dark, 1280 and 390, reviewed |
| RC-13/14 | Gate on, bridge connected, multi-browser on | The rail and the phone menu (under Tabs) offer Desktop, and it streams and controls. The Browsers tab reads "Desktop and browsers", with a status card whose Control opens control mode |
| RC-16 | Bridge reports two displays; a paired device watches and controls | Both are listed. Capture names each display at its share of the viewer's stage, frames carry their display, and input names one (an unknown one is refused). A bridge without displays streams as before |
| RC-17 | This Mac opens its Desktop page | A view-only preview at about a frame a second per display: no session, no notice, no input, and Stop at the Mac leaves it open. Paired devices can't preview |
| RC-18 | Two displays in the browser at 1280 and 390, and on This Mac | The arrangement keeps positions and sizes, and a click reaches the display under it. Phones get All and a button per display that zooms to it. This Mac shows the preview without Control. English and Chinese |

## Remote control execution record

RC-01–10 and RC-13/14 (2026-12-03) pass on branch `remote-control`:
- `remote-control.test.ts` covers RC-01–10 in three cases against an in-process Host with a synthetic bridge, and passed three times in a row;
- the RC-13/14 browser test passes.

**Regression checks:**
- The browser viewer now shares the extracted pointer binding in `stage-input.ts`. Its keyboard handling is unchanged.
- Browser jobs pass 37/37, Muse pages MP-17 and MP-22 pass, the services viewer case passes, and pairing passes 14/14.
- Lint shows only the base's 10 typecheck errors.

**RC-12 review:** an isolated Host with the owner's gate set, plus a synthetic bridge streaming a rendered mock desktop (never a real screen). Screens checked:
- This Mac: off, Turn on dialog, on, "Controlled from QA phone";
- the phone: menu sheet, watch, control with keyboard, dark;
- the laptop: control, the Browsers tab card, the Settings row, Chinese dark.

The bridge received exactly the tap, text, click, ⌘C and typed input.

**Fixed during review:**
- Desktop listed under Spaces in the phone menu;
- the phone stage was letterboxed;
- the Mac page did not update its sessions;
- the card and keyboard texts were truncated;
- the Chinese "打开" was ambiguous.

**Still open:**
- pinch zoom on phones is a follow-up.

**RC-11 without permissions (2026-12-03):** the real Mac bridge (R2, `ComputerBridge.swift`).
- **Setup:** a Debug build with its own bundle ID (`com.openox.agent.qa`), so it has no Screen Recording or Accessibility and leaves the owner's app, defaults and data alone; `-LocalHostHome` and `-StateDirectory` point at temp folders.
- **Against an isolated in-process Host on port 9885:**
  - the bridge connects and its hello reports the display (1512×982 points), no permissions and the real lock state;
  - Turn on and Turn off add and remove the menu bar item ("Remote control is on");
  - after a Host restart it reconnects with the new secret.
- **Against a Host double that opens a session** (the real Host needs Screen Recording first):
  - the notice and the menu read "Controlled from QA iPhone" with Stop, and return to "Remote control is on" when the session ends;
  - no frames are sent without Screen Recording, and the pointer doesn't move without Accessibility;
  - a lost bridge removes the item and reconnects;
  - Chinese reads "QA iPhone 正在控制", "停止" and "远程控制已打开".
- **Rendered notice:** reviewed in English and Chinese.
- **Result:** all 18 checks pass. The first run was on a locked screen, so the checks read the indicators and draw the notice through DEBUG automation. A later run on the unlocked screen also passed the Accessibility checks: the notice exposes its text and Stop, and pressing Stop sends `stop` to the Host.

**RC-12 in the iPhone app (2026-12-03, 0048):** the Debug app on Simulator `ox-1` (claimed, booted and shut down by the run), against an isolated in-process Host on port 9886. Remote control was on, and a synthetic bridge streamed a rendered mock desktop.
- **Flow:** pair by address and code, Get started, the phone menu (Desktop under Tabs), then:
  - watching the Mac;
  - Control, after which a tap reaches the bridge as a left click near the middle;
  - Keyboard, Type here and Send, after which the bridge gets "hello from iPhone";
  - End, which returns to watching;
  - the same in Chinese dark.
- **Result:** 10 checks pass, and the menu, watch, control, keyboard-bar and Chinese-dark screens are reviewed.
- **Test note:** idb doesn't list a web view's elements, so the driver finds web controls by hit-testing (`idb ui describe-point`) on a grid.

**Fixed during RC-11:**
- the SwiftUI `MenuBarExtra` never appeared, because a constant scene binding isn't re-read; it is now an `NSStatusItem` driven by the bridge;
- the prominent Stop button turned grey in the inactive app; it is now always red;
- with the gate off, an old bridge secret kept the app retrying; the Host now removes it;
- a viewer joining a still screen waited for a change; the Host now sends it the latest frame.

**RC-16–18 (2026-12-03, decision 0052, branch `multi-display`):** a synthetic bridge with two displays, because the owner's Mac has one.
- `remote-control.test.ts` passes 7/7 (RC-01–10, RC-15–18), and the RC-13/14 browser test still passes with a bridge that reports no displays.
- The Mac bridge reports its displays, captures each requested one with its own stream and maps input to that display; the macOS and iOS apps build.
- **Still open:** RC-11 with a real second monitor.

**RC-11 on the owner's Mac (2026-12-03, installed `53117679`):** remote control turned on, Screen Recording granted, Accessibility not yet granted.
- A temporary device ("RC-11 viewer", revoked afterwards) paired through This Mac and opened the Desktop page.
- **Pass:**
  - This Mac sees the bridge with Screen Recording;
  - the viewer shows the live screen;
  - the Mac shows "Controlled from RC-11 viewer" with Stop;
  - without Accessibility, the viewer says control needs it;
  - Stop at the Mac ends the session and the viewer says so, and the notice closes;
  - This Mac revokes the viewer.
- **Not run:** a click and typing in a test document, which need Accessibility.

**RC-11s–u (2026-12-03, decision 0052):** the real Mac bridge (QA build, no permissions) against a Host double, with a virtual 1920×1080 "QA Monitor" added for the test through CoreGraphics' virtual display API.
- **Pass:**
  - hello lists the built-in display with its name, frame in points and main flag;
  - the second display is reported to its right with its name, frame and main flag;
  - removing it reports one display again;
  - without Screen Recording, neither display sends frames.
- **Result:** 4/4 pass.
- **Test note:** macOS removes a virtual display only while a display is awake.
- **Waiting:** streaming two real displays needs an unlocked Mac, because the Host stops capture while the Mac is locked.

**RC-19 in the iPhone app (2026-12-03, decision 0052):** Simulator `ox-1` against an isolated in-process Host on port 9894, with a synthetic bridge streaming two mock displays.
- **Flow:**
  - pair by address and code, then Desktop from the phone menu;
  - the strip reads All, 1, 2, with the display names in the labels, and there's no keyboard button while watching;
  - 2 zooms to the monitor, then Control;
  - a tap in the middle reaches the bridge on the monitor, and Keyboard with Send delivers text;
  - All, then End, which returns to watching and hides the keyboard;
  - capture asked the bridge for both displays.
- **Result:** 12/12 pass, recorded on video; the screens are reviewed.
- **Fixed from the review** (`3d34a186`): the keyboard button showed while only watching, where typed text never reached the Host. It now appears with Control, and RC-18 checks this.

**Code origin:** capture and input are adapted from ReLand's `ReLandHostCore`, with attribution in `NOTICE` (0049). Following ReLand's own handling, capture now restarts itself when the system stops the stream, up to three times before a frame arrives.

**RC-11 control and two displays on the owner's Mac (2026-12-03, 10:10–10:20 PT, installed `5f9f5af8`):** the owner granted Accessibility and approved each run while present.
- **RC-11 control:** a temporary viewer ("RC-11 viewer", revoked afterwards) took control. A click and typing landed in a TextEdit note the test created in /tmp, and ⌘S saved it, which was read back. Stop on the Mac's notice ended the session, and the notice closed. 8/8.
- **RC-19 real:** a virtual 1920×1080 "QA Monitor" was added for the run and removed afterwards.
  - The installed app reported both displays, and This Mac's Desktop page previewed both.
  - A temporary viewer ("RC-19 viewer", revoked) streamed both live in their arrangement.
  - In control, a pointer move over the monitor's image put the real pointer on that display; there was no click.
  - At 390 the strip read All, 1, 2.
  - 9/9.

**Still needs the owner at the Mac:** RC-11 from the iPhone app on a physical phone over Tailscale.

**Full-screen control with a real keyboard (2026-12-03, RC-20–26, decision 0055):** the owner asked, while controlling the Mac from the iPhone app, for full screen on Control, a way to leave full-screen apps (Spaces), to switch apps and screens, Space, Tab and the function keys, and typing that goes straight to the Mac.
- **RC-20** (protocol, synthetic bridge): held modifier sets reach the bridge as the union of every viewer's; bad sets are refused; a session ending or its device being revoked releases its keys. It failed before the change.
- **RC-21–25** (browser, a phone at 390 in English light and a laptop at 1280 in Chinese dark):
  - Control fills the screen, with no page chrome or sideways scrolling.
  - Previous space, Mission Control and next space send ⌃←, ⌃↑ and ⌃→. More sends F11, ⌘Space and ⌃⌘F.
  - Switch app holds ⌘ for Tab, Tab, and releases it on the next tap.
  - Every key in the panel works, and ⇧ is held around a click.
  - The device keyboard sends text as typed. Space and Delete go as keys, and an input method's word goes once. ⌘ then c is the shortcut.
  - Hardware ⌘ is held for Tab, Tab, and ⇧ is held through a drag.
  - Leaving browser full screen keeps control. A resize reconnects without a gap (the picture stays, and ⌘ stays held).
  - End releases everything.
- **RC-26:**
  - **iPhone app** (Simulator `ox-1`, synthetic bridge), 15/15: Control hides the status bar (no clock in the top strip, read by Vision text recognition); Mission Control; ⌘ held for Tab; typing; ⌘ then c with the keyboard up; End brings back the page and the status bar; then Chinese dark.
  - **Mac bridge** (QA build, a DEBUG check that collects events instead of posting them), 7/7: held ⌘ as real modifier presses; fn and keypad flags on ⌃← and ⌃↑; fn on F11; no ⌘ on typed text; release.
- **Fixed from the screens:**
  - the phone's keys overflowed (F1–F12 now take two rows of six);
  - a reconnect blanked the picture and let go of held keys (the stream now hands over);
  - on iPhone, the bar above the keyboard covered the toolbar (the view now follows the visible viewport), the top strip under the Dynamic Island stayed white (full-screen control now reaches under it), and tapping a button first only closed the keyboard (buttons no longer take focus).
- **Also passing:** RC-18 updated to the control view, remote control 9/9, Computer page 8/8, computer use 21/21, workspace RC, NA and CE 12/12, workspace entry 6/6; tsc 0 errors.
- **Not covered yet:** landscape rotation on a device, and a real Mac (Spaces, Mission Control and the app switcher move the owner's screen, so they need the owner at an idle time).

**Pinch to zoom on phones (2026-12-03, RC-27, decisions 0049 "Phone: zoom" and 0055):** the owner asked to zoom with two fingers and, once zoomed, to move the view with one finger.
- **Behaviour:** two fingers spreading or closing zoom the screens (1 to 6 times, around the pinch). On a zoomed view, one finger moves it. Neither reaches the Mac.
- **Still for the Mac:** a tap clicks where it lands on the zoomed screen; a finger held still for 350 ms first, then moved, drags; two fingers moving together scroll. Without zoom, touches go to the Mac as before.
- **Sharper frames:** a zoomed view asks for frames up to two and a half times its size, through the gap-free reconnect.
- **RC-27** (Chromium, real multi-touch through its input protocol, phone at 390): a 4× pinch with no input to the Mac; a 100 px move of the view with no input; a tap at 0.6, 0.5 of the zoomed display; hold then move drags; a two-finger scroll; pinching in returns to the whole screen. It failed before the change.
- **Also passing:** remote control 10/10, Computer page 8/8, and the take-over viewer, which shares the touch code without zoom (services 1/1, browser jobs BJ-14 and SS-01 2/2).
- **Not run:** a pinch on the iPhone Simulator or a device (idb has no multi-touch).

**The Muse app shell (2026-12-03, AS-01–AS-14, decision 0056):** the owner asked for the Muse app's information architecture, navigation, glass, colour, motion and haptics, with Main chat, Feed, Ideas, Goals and Computer in the bottom bar and a left sidebar with Tabs, Connectors, Spaces and Side chats whose bottom bar holds Search, New chat and Settings.
- **Gate:** `OPENOX_MUSE_APP_SHELL` (default off; needs Muse parity and rich answers). The Host reports `appShell`; the page marks the document `data-app-shell`.
- **Tab bar:** a floating glass capsule with Main chat, Feed, Ideas, Goals and Computer, then Spaces placed in the main tabs (at most six). The selected tab's capsule slides between tabs.
  - Phones: always shown, except while typing, in Settings and in full-screen control.
  - Wide screens: shown only while the sidebar is hidden.
- **Sidebar:** the agent's name, then Tabs, Spaces (Library, sidebar Spaces, Create a space), Connectors (connected ones, Add a connector) and Side chats. A glass bottom bar holds Settings, Search and New chat.
  - Phones: ≡ slides it in, with the page moving right as a rounded card. The card, a swipe left or Esc closes it.
  - Wide screens: a column; ≡ hides and shows it, remembered on the device.
- **Moving rows:** ⋯ on hover, right-click or a long press offers Move to Tabs or Spaces, Move up or down, and Hide for a Space.
  - Spaces change their Host placement and order, so every device follows.
  - Pages are remembered on the device (`ox.appNav`).
- **Header:** ≡, the avatar with a glass name pill that shows the step while the agent works, and each page's own actions in a glass capsule.
- **Spaces:** open full-bleed, with Edit in chat and the moves in ⋯.
- **Look:** user bubbles tinted from the chosen accent, a slimmer composer above the tab bar, and short chats sitting at the bottom. Reduced motion turns off the transitions.
- **Help & support:** gains Report an issue and Keyboard shortcuts, which the rail's menu held.
- **iPhone app (build 7):**
  - `openoxNative.haptic(kind)` plays the system haptics: a selection tick for tabs and sidebar pages, a light tap for the sidebar and sending, and a medium tap for a long press.
  - `openoxNative.edgeToEdge(on)` lets the page reach under the status bar.
  - Older builds ignore both.
- **Tests:**
  - **AS-01–AS-12** (Chromium, `app-shell.test.ts`), with the gate off and on, at 320, 390, 1024 and 1280, in English and Chinese, light and dark: a fake iPhone bridge, reduced motion, a CDP long press and a stubbed connector list.
  - **AS-13:** the iPhone app on Simulator `ox-1` against an isolated Host. Edge to edge (the Space's colour reaches the status bar), the tabs, the sidebar and a full-bleed Space, and the haptics in the app's log, in English light and Chinese dark, recorded.
  - **AS-14:** the QA Mac app with its own Host. The sidebar column with no rail; ≡ shows the floating tab bar; Chinese.

**The app shell, second and third rounds (2026-12-03, AS-15–AS-26, decision 0056):** the owner's review ("run the e2e screenshot reviews on each pages, animations and navigations, dialogs, bottom sheets on all pages and features") and a recorded journey in the real iPhone app.
- **Safe areas (AS-15, AS-16, AS-16b):** with the iPhone app edge to edge, Settings and its pages, tall cards and bottom sheets keep their headers below the status bar and their ends above the home indicator. The full-screen file and diagram viewers, the image lightbox and the side product panel keep their own size.
- **Computer page (AS-17):** no page padding inside the Screen sharing card. Watching an unzoomed screen, a swipe on it scrolls the page; two fingers still zoom it, and a zoomed or controlled screen takes every touch.
- **Chat (AS-18/19):** the message box floats over the chat with the tab bar, and messages fade under both and under the glass header. If the list was at its newest message when the keyboard opens, it stays there; otherwise its place is kept. The list scrolls with the keyboard up, and Jump to the latest keeps the keyboard.
- **Space ⋯ (AS-20):** no Pin/Unpin Space; Move and Hide cover it.
- **Agent sheet (AS-22):** a tap on the dimmed page only closes it; it used to press what was under it too, so a tap on the avatar opened it again. Toasts and alerts above the dim still work. A flick down, or a drag the system cancels, closes it, and it slides away from where it is.
- **Menus (AS-23):** a hairline between groups, not iOS's heavy default rule.
- **Focus (AS-24):** after a tap, what the page focuses (a dialog's first button, a menu's first item) shows no ring; Tab, or an arrow, Enter or Space outside a text field, brings rings back.
- **Settings motion (AS-25):** on phones a page pushes in from the right and Back slides the list in from the left; nothing animates on opening or with reduced motion.
- **VoiceOver:** the header avatar's picture no longer takes touches, so VoiceOver finds the avatar's button there instead of the message behind the header.
- **iPhone app (build 8):** no web form bar (previous, next, Done) above the keyboard while the app shell is on.
- **Tests:**
  - **AS-01–AS-25** (Chromium, `app-shell.test.ts`) 17/17; each check added in these rounds failed before its change.
  - **AS-21 and AS-26:** the iPhone app on Simulator `ox-1` (iPhone 16 Pro), recorded. The journey pairs by link, then covers chat with the real software keyboard, the tabs, the sidebar, a Space and its menu, Settings, Search, the agent's sheet, menus, Feed, Goals, the Computer page and pairing, Library, a long-press move and a new chat, in English light and Chinese dark. 54/54, read with text recognition and VoiceOver hit-testing; the screens and the recording's motion were reviewed.
  - **Not run:** a pinch in the Simulator (idb has no multi-touch) and a physical iPhone.

**The app shell, fourth round (2026-12-03, AS-27–AS-30, decision 0056):** the owner asked: "the settings page should be the bottom sheet, not the whole page".
- **Settings sheet (AS-27):** on phones and windows up to 899 px wide, Settings is a sheet, as in Muse.
  - It stops 10 px below the status bar, with 24 px rounded top corners and a grip, over the dimmed page.
  - The list's title sits at the sheet's top, and Log out clears the home indicator. A page's Back, title and Close sit at the sheet's top.
  - Wide screens keep the centred window, and with the gate off phones keep the full-page Settings.
- **Motion (AS-28):** the sheet slides up as it opens and down as it closes, and its dim fades in and out. With reduced motion it appears and goes at once.
- **Dragging (AS-29):** a drag down on the grip or the header follows the finger.
  - Past 100 px, or with a flick, the sheet closes, sliding on from where the finger let go.
  - A short slow drag settles back.
  - Taps on Back and Close still work.
- **Tests:**
  - **AS-27–AS-29** (Chromium, `app-shell.test.ts`); each failed before the change.
  - **AS-30:** the recorded iPhone journey in the Simulator opens Settings, a page and Back, and drags the sheet closed.

**The app shell, fifth round (2026-12-04, AS-31–AS-36, decision 0056):** the owner asked, with recordings of Muse and of OpenOx:
- "Rework the "+" menu into a bottom sheet matching how Muse does it, and replicate Muse's dismissal logic when tapping an option or closing."
- "Long-press a message to bring up emoji reactions and action options (like in Muse)."
- "When typing in the inbox, scrolling down while already at the bottom causes the screen to flicker/bump."

Behind `OPENOX_MUSE_APP_SHELL`:
- **"+" sheet (phones):** Muse's inset card over the dimmed page: Library tiles (Camera, Photos), then Add files, Add videos and Services.
  - Opening it lowers the keyboard.
  - A tap outside, a drag down or Escape closes it and brings the keyboard back.
  - A choice closes it and opens the picker in the same tap.
  - In the iPhone app (build 9) the choices open the system's own pickers, with no second menu. The app uploads the files from disk with the same progress chips.
  - Wide screens keep the menu.
- **Long press (a right-click on a desktop):** the message lifts over the dimmed page.
  - Above it: OpenOx's six reactions. Below it: Reply, Copy, Select, Share and the message's own actions.
  - A reaction, an action, a tap outside or Escape closes it. Select shows the text to select, with Copy.
  - On phones a long press no longer selects message text.
- **Typing:** a drag past the end of the chat, or on anything that doesn't scroll, no longer pans the page. That pan was the bump: iOS moved the visible area and the layout snapped it back. Scrolling up and text fields are unaffected.
- **Large files:** they can be deleted from Library. Its checked removal fits files up to 1 GiB: 20 files and 20 GiB a selection, comparing recorded hashes and reading nothing.

**Execution:**
- **AS-31/32, AS-33 (with the gate off too) and AS-34** (Chromium, `app-shell.test.ts`, phone and desktop, screenshots reviewed): pass. A mutation that removes the scroll guard is caught.
- **AS-36** (a mock app bridge in Chromium): the sheet's choices call the app's pickers and never open a file chooser. Upload, progress, the 1 GiB refusal with the file let go, and no-camera all behave as described.
- **AS-35g** (`linux-host-uploads.test.ts`): Library removes a 40 MiB attachment with the gate on; with the gate off the 32 MiB bounds stand.
- **iPhone Simulator journey** with build 9, recorded (session evidence `journey-as5`), English light and Chinese dark: all 28 checks pass.
  - Covered: no movement when dragging past the end with the keyboard up; a slow drag up the chat still scrolling while typing; the "+" sheet with the keyboard down, and a tap outside bringing the keyboard back; the Files and Photos pickers opening straight from the sheet; a photo uploaded from disk and stored by the Host; the long-press menu on a reply and on your own message; Copy.
- **Code review:** it found four issues, each fixed.
  - **Scroll guard direction:** the typing scroll guard judged each move separately, so a slow drag (first samples a pixel or none) could be stopped mid-chat. It also gave up at the first scroller at its end. Each gesture is now judged once, from its first few pixels, and a stopped drag stays stopped. Any scroller from the finger outwards that can move that way takes the drag.
  - **Gate-off cost:** its blocking listener was installed on all phones, even with the gate off. It's now added only while typing with the app shell, and removed after.
  - **Picker fallback:** a picker's 2-second fallback could end a newer picker's request. Each request now has its own token.
  - **No camera:** the app's "no camera" reply arrived as undefined and threw. It now replies null, and the page accepts either.
  - **Coverage:** AS-34 now covers a slow drag in mid-chat and a jitter at the bottom; Chromium drops moves inside its touch slop, so the per-sample case is covered on the iPhone. AS-36 covers an undefined reply, and the mutation that reverts it is caught.
  - A second look at the fixes found nothing further.
- **Regression on `544da85c`:**
  - app shell and uploads: 32 pass, with three capture-only runs skipped;
  - computer use, remote control, the Computer page, notifications, the Host and media: 87/87;
  - the workspace suite: 366/368, and the two order-dependent tests pass alone;
  - the typecheck.
- **Owner's Mac:** `544da85c` installed at 13:25 UTC on 12-04, after an idle check; the last activity was an automatic Feed run at 11:46 UTC.
  - It's a clean, team-signed Release build whose `BUILD.json` names the commit.
  - 46 gates and 65 conversations are kept, the bridge reconnected, and the tailnet pairing page responds.
  - `OPENOX_MUSE_APP_SHELL` was already on, so this round is live there.
- **iPhone build 0.1.0 (9):** in TestFlight since about 16:40 UTC on 12-04, once the owner approved the keychain prompt for the Apple Distribution key. It's valid, with What to Test in English and Chinese, and was approved for the public link at once.
- **Not run:** a physical iPhone (haptics, the real camera).

**The app shell, sixth round: one overlay kit and the chat rules (2026-12-04, AS-38–AS-51, decision 0061):** the owner asked for an end-to-end review of every page, sheet, dialog and menu on the phone, naming these problems, with a recording from 09:17 PT:
- "the dropdown menu of the model selection is not working in phone, we can use the bottom sheet for the model selection";
- "the "reconnecting host" label should be centralized text";
- "the bottom sheet of the "+" selection is not all covering the bottom";
- "shouldn't all dialogs, bottomsheets are having a UI library (common component) … and the behavior of the common components should be aligned";
- "the message can be scroll down to the empty space (even when it is focusing the input box)";
- a clear plan for the list, keyboard and sheets in every situation.

The rules (L1–L12, K1–K9, S1–S8, D1–D4, M1–M4, T1–T3) are in the business repo's `plans/personal-agent/app-shell-interaction-rules.md`.

**Behind `OPENOX_MUSE_APP_SHELL`, on phones:**
- **`web/overlay-kit.ts`:** one set of rules for every sheet, dialog and menu.
  - **Sheets:** `sheet()` is a bottom sheet attached to the bottom edge: full width, 24 pt corners, a grip, one dim. A drag down from the grip's strip (or anywhere on a short sheet) closes it, and it slides away. Closing gives the field being typed in its focus back. New `actionSheet()`.
  - **Built on `sheet()` or sharing its dim and marks:** the "+" sheet, Settings, the agent sheet (its dim is now a layer of its own), Muse's More sheet, `ask()`, `formDialog()` and the long-press layer.
  - **Menus:** a menu lowers the keyboard, stays above it, and passes no outside tap on. It brings the keyboard back after a close without a choice, or after a choice that opened nothing.
- **The model chip opens a sheet.** While a reply runs it opens anyway, says why, and greys the rows out; the Host refuses a change then. Wide screens keep the select.
- **The chat:**
  - no blank space to scroll into (no pin);
  - sending goes to the newest message;
  - a reply is followed until the question reaches the top;
  - a tap on the list lowers the keyboard;
  - at the newest message, the keyboard rising or falling keeps it there;
  - "at the newest" allows about two lines;
  - once the person moves the list up (a finger, wheel, trackpad, keys or the scroll bar), it's theirs until they're back at its very end, tap ↓ or send; nothing moves it under a finger;
  - ↓ goes to the newest message and follows it, even while a reply streams in;
  - the newest message settles above the box's border box.
- **Toasts float** above the message box and tab bar. **The reconnecting pill** is centred on one line below the header. With Side chats open over the chat on a phone, it goes aside with the main column, off the drawer's tabs, and comes back to the middle when they close (AS-43/48, added 12-13).

**Execution:**
- **Chromium** (`app-shell.test.ts`, phone 390, English light and Chinese dark, screenshots reviewed):
  - new AS-38/39/40/50, AS-41/42, AS-43/48, AS-44/45/46/47, AS-45s, AS-45t, AS-46b, AS-46c and AS-46d pass;
  - AS-31/32 now expects the attached sheet, and AS-22 the dim layer;
  - mutations that remove each rule are caught (12 of 12).
- **iPhone journey AS-51** (the real app on the Simulator, recorded, session evidence `journey-as6`), English light and Chinese dark: 49/49 at first. The final run, with the review and iPhone fixes and AS-53 (the message box; a small scroll up, ↓ and a quick flick during a streaming reply): 56/56.
  - **It covered:**
    - the chat at rest and after a send, with no blank space;
    - the model sheet; "+" with the keyboard;
    - a long reply stopping at its question, and ↓;
    - the keyboard with the list;
    - ⋯, Rename, a toast, a long press, the agent sheet;
    - every tab, the Goals question;
    - the sidebar and Settings (a page pushed in, then dragged closed);
    - the reconnecting pill while the Host was stopped.
  - **The run found three problems, each fixed:**
    - **The agent sheet's dim:** the iPhone drew the glass header over its spread-shadow dim.
    - **Keyboard after a send:** the keyboard rising after a send left the list a few lines short of the newest message. A row added under the reply wasn't followed, and the iPhone resizes the view in steps.
    - **A stale bottom inset:** the message box's padding changes weren't observed.
- **Code review** found seven problems, all fixed, each with a case that fails without its fix (7 more mutations caught). The menu fix has two layers, and reverting both is caught.
  - **A reply streaming in wasn't followed:** only renders moved the list, and the fixture model sent each reply in one chunk. The streaming paint now follows it too (AS-45s, a reply in 40 parts).
  - **Gate off: a toast shown in a sheet was lost when the sheet closed** on classic pages. The order (close, move the toasts, remove) is back.
  - **A drag that "Discard changes?" turns down left the sheet shifted.** It springs back now.
  - **No keyboard after a menu choice that opens nothing:** the menu handed the focus to its button first.
  - **A "+" choice brought the keyboard back before the picker opened:** the dialog restored the focus as it closed. Sheets lower the keyboard before opening.
  - **A wheel or trackpad scroll right after sending was undone** by the reply. Any scroll up ends the move to the newest message (AS-46c).
  - **The product panel:** it became a bottom sheet at 700–899 points and its side-panel backdrop was dimmed. It is the kit's sheet below 700 only.
  - The generic cases are in the new `overlay-kit.test.ts`, which runs the web client's own modules on a bare page, gate off and on.
- **A second review pass** found three more problems, all fixed with cases that fail without them:
  - **Scrolling up while a reply streamed in was undone every frame**, except with a fast flick. "At the newest" allowed about two lines (48 points), and a slow drag or a small wheel step moves less than that between two frames. Now a move up from the furthest down the list has come leaves it to the person, and nothing moves it under a finger (AS-46d: a resting finger; a drag in 12-point steps; 30 points with the scroll bar or keys; wheel steps of 12 points; back at the end, it follows again).
  - **↓ while a reply streamed in never caught up with it:** the stop at the question took the list back. ↓ now ends that stop (AS-45s, a reply of 60 sentences at 100 ms).
  - **The product panel at 700–899 points still dimmed the page and slid down as it closed.** From 700 it closes at once, as before the kit, and a drag from its top doesn't move it.
  - **A third look found a race:** a redraw (a view arriving, a diagram finishing) between the person's scroll and that scroll's own event put the list back, and AS-46d failed 2 runs in 9. A move up not yet reported now counts before any move of the list. AS-46d repeats it every time: 30 points up with a redraw at the same moment.
  - **A fourth and fifth look:** in Chromium, turning the phone at the newest message left the newest line under the box (70 points short).
    - The browser's scroll anchoring moved the list as it reflowed, which counted as the person scrolling. Anchoring also followed a growing reply under a resting finger.
    - Turning anchoring off altogether lost a reader's place in older messages instead.
    - So anchoring is off only while the list follows the newest message or a finger is on it. Once the person has the list, it keeps their place.
    - On the iPhone (WebKit doesn't anchor here) nothing changes.
    - AS-46d turns the phone and back at the newest message of a long chat, and while reading older messages.
- **The iPhone journey then found three more, which Chromium and desktop WebKit didn't show:**
  - After a send, the answer stopped 16 points short of the end.
  - With the keyboard rising after ↓, the newest line went under it.
  - ↓ during a streaming reply didn't follow it.
  - **The cause, seen with a temporary readout on the iPhone's screen:** after OpenOx moves the list, the iPhone briefly reports earlier positions. For example, 1052 just after a move to 1068, and 2349 during the keyboard's rise after a move to 2578. Those counted as the person scrolling up, and the list stopped following.
  - **The fix:**
    - With only a finger to scroll with (iPhone), a move up counts as the person's only while a finger is on the list, or within a second after it swiped (its momentum). With a pointer (a wheel, keys, the scroll bar), any move up counts, as before.
    - A move up also doesn't count if the list has changed size since OpenOx last moved it (the keyboard going down or up, a rotation), as the review first suggested.
  - **AS-46d** adds a move with no finger on a phone, a quick flick, and the keyboard going down with a redraw in the same moment. The journey adds a quick flick during a streaming reply.
- **Found while measuring:** AS-45s failed about 1 run in 5, before and after the change. A view asked for before the Host had the message (a refresh in flight as the person sent) said the chat wasn't busy, which ended the stop at the question at once. Views are now numbered as they're asked for, and only one asked for after the Host took the message can end the stop (AS-45t: such a view held back and delivered mid-reply). After all the fixes, the six list cases (AS-44/45/46/47, AS-45s, AS-45t, AS-46b, AS-46c and AS-46d) passed three rounds of three, alongside the workspace suite.
- **Mutations for this pass:** 15 caught, including the code the review saw, anchoring left on everywhere and anchoring turned off everywhere. The reset at ↓ or a send has two layers, and reverting both is caught. Four can't fail a test here:
  - moves of under half a point a frame (an iPhone's slow drag): Chromium's scroll offsets are whole pixels;
  - recording OpenOx's own moves of the list;
  - noting when the Host took the message: without it, the stop lasts until the question is passed or the next send, with no visible difference;
  - turning anchoring off under a finger as well as at the newest message: it mirrors the hold, but no case here shows the difference.
- **Regression** on the final code: type check clean. The eleven web and Host UI suites: 142 pass, 3 capture tests skipped. The workspace suite: 366/368, and the two order-dependent tests pass alone. One earlier run also failed NA-25/27 once: the Host answered before it had recorded its port, a start-up race. No Host code changed in this round, and it passed on 3 reruns and in the final run.

**The message box, sixth round (2026-12-04, AS-52–AS-53, decision 0061, rules B1–B7):** the owner asked, with a recording of Muse from 16:51 PT: "look at the behavior of the inbox when typing long message with multiple lanes, and removing to one lane only, i like this design in muse, do the same, check its animations".
- **Muse, measured at 60 frames a second:**
  - The box is a pill while it holds one line.
  - From a second line (Return, or a line that wraps) it becomes a card, in about 0.15 s with an ease-out. It grows upward from its bottom edge, and the text glides from beside + to the top left. +, the microphone and send stay where they are, in a row under the text. The chat above rises with it.
  - It stays a card back down to one line, and turns back into a pill only once it's emptied. Then the placeholder glides back, and the microphone slides into the send button's place.
  - The first character makes the send button grow in.
- **Behind `OPENOX_MUSE_APP_SHELL`, on phones:** `resizeComposer()` decides the shape. `composerMotion()` animates a change of shape: the box's height (its contents sit on its bottom edge and it clips them), the text's glide, and the microphone's slide when the send button goes. The list follows the height as it changes (L9). Gate off, and wide screens: unchanged.
- **AS-52** (Chromium phone): every rule, with reduced motion and the gate off, and dictation in a card. Screenshots reviewed: the pill, the card growing, two lines, one line, and a wrapped line.
- **Review:** dictating in a card squeezed the recording strip beside the controls, because the card's layout outranked the rule that hides them while recording. The card layout now applies only when the box isn't recording; AS-52 checks it.
- **On the iPhone** (AS-53, the journey's recording at 60 frames a second): the card grew from the bottom edge and the text glided, but almost all of it in the first frame. The timing is now Muse's measured curve: 0.18 s, an ease-out cubic.

**The app shell, seventh round: tabs, the side chat menu, the model and zoom (2026-12-04, AS-54–AS-66, decision 0062):** the owner asked, with Muse recordings from 17:36, 17:39 and 17:42 PT:
- move the model choice out of the top right, with a suggestion where;
- "why the whole app can be zoomed in/out with the two fingers? shouldn't the zoomed in/out only applied to the screen sharing?";
- no ⋯ at the top right, only the functions Muse has for chats in the sidebar (its long press);
- Tabs the person arranges: pages and Spaces move in and out (not side chats), Main chat stays, at most five, the tab bar follows them, and with only Main chat there's no tab bar.

The rules (N1–N18, Z1, Z2, P1, P2, and T1 for toasts over the sidebar) are in the business repo's `plans/personal-agent/app-shell-interaction-rules.md`.

**Behind `OPENOX_MUSE_APP_SHELL`:**
- **The model** is a row in "+" with the model's name, opening the model sheet (phones), or Model in the "+" menu (wide screens). The header has no model chip and no ⋯.
- **Zoom on phones:** the viewport has `maximum-scale=1, user-scalable=no`, and gesture events are refused on finger-only screens. Screen sharing, files, photos and diagrams keep their own zoom; a Feed photo opens full screen with the file viewer's zoom.
- **Side chats** (`pressLayer()` and `liftMenu()` in `web/overlay-kit.ts`; a message's long press now uses the same layer):
  - a long press (a right-click, or the row's ⋯ on hover or by Tab) lifts the row over the dim with Rename, Pin or Unpin, Archive and Delete;
  - Pin is the chat's favorite flag, sorted first, with a pin mark;
  - Archive asks Muse's question, moves the chat's recurring schedules to Main chat (starting Main chat only when there are some), and hides the chat from Side chats; Settings › Data controls › Archived chats opens, unarchives or deletes it;
  - Delete asks and removes the chat;
  - "Side chat archived" and "Side chat deleted" sit on the sidebar's bottom bar, and the sidebar stays open; an open chat is replaced by Main chat behind it.
- **Tabs** (`arrangeRows()` in `web/app-shell.ts`):
  - a long press lifts a page or Space row (a mouse drags at once), and the others slide aside;
  - dragging into full Tabs pushes the last tab to the top of the rest, live, and back if the row leaves again in the same drag;
  - rows stop after Main chat and above "Create a space"; Escape cancels;
  - the Move menu (right-click or ⋯) does the same with a mouse or keyboard;
  - with only Main chat there's no tab bar, and the message box sits at the bottom.
- **Host:** a chat's PATCH takes `favorite` and `archived`. `PUT /api/settings/app-navigation` keeps the arrangement (at most four tabs after Main chat), runs one at a time, and sets each Space's placement and order so the classic pages agree. A device's earlier local arrangement is carried over once.
- **Gate off:** unchanged (the header's model and ⋯, zoom, no new PATCH fields, the new route 404).

**Execution:**
- **Chromium** (`app-shell.test.ts`): new AS-56, AS-57/58, AS-59/60, AS-59b, AS-61/62/63 and AS-65; AS-05/64 rewritten for the arrangement kept on the Host and a mouse drag; the earlier cases now expect the model in "+". Screenshots reviewed.
- **Testing found and fixed:**
  - a side chat's row drawn without its class at first, which stopped the sidebar starting;
  - the pin mark hidden by the unread mark;
  - Data controls' Archived chats not redrawn;
  - a Space's placement refused after its revision changed (now tried once more);
  - Spaces jumping back until the Host answered (now moved at once);
  - redraws under a pressing finger (now held until it's let go).
- **Code review** found these, each fixed with a case that fails without its fix:
  - a press during a drop's settle;
  - the browser's own drag of a row's image;
  - a press released off its row;
  - two arrangements at once (now one at a time, each Space read again);
  - a failed save leaving the Spaces moved;
  - archiving with no Main chat;
  - a keyboard click swallowed by the press layer;
  - new attributes on rows with the gate off.
  - A second look found one more: archiving started Main chat even with nothing to move.
- **Mutations:** 28 caught. Two survived at first, and their cases were strengthened: archived chats listed again after a fresh load (AS-59/60 now reloads), and arrangements not taken one at a time (AS-65 now overlaps two in the Host). A two-finger guard on the shared screen, added during the iPhone run, turned out to exist already (since 0049) and was removed.
- **iPhone journey AS-66** (the real app on the Simulator, recorded, session evidence `journey-as7`), English light and Chinese dark: 37/37. Drags use raw touches (this idb companion has no drag-and-drop or multi-touch), so pinches are checked in Chromium only. Reviewed against the Muse recordings, frame by frame:
  - the lift, the menu, the dialogs, the slide aside, the live push-out, the tab bar following and no tab bar matched;
  - scrolled, the sidebar's list ran under the status bar's clock and showed through the bottom bar's glass; it now fades under both (N18);
  - the toasts spanned the screen across the sidebar's edge, and archiving the open chat closed the sidebar; as in Muse, they now sit on the sidebar's bottom bar and the sidebar stays open (T1, N14, N15).
- **Regression:** type check clean; `app-shell.test.ts` 42 pass, 3 skipped; the other eleven web and Host UI suites 121 pass; the workspace suite 366/368 before the toast change (which only touches the app shell), and the two order-dependent tests pass alone.
- **Not run:** a physical iPhone (the drag's feel, haptics, a real pinch on screen sharing). The Mac app still magnifies with a trackpad pinch (`allowsMagnification`), an open question in 0062.

**The app shell, eighth round: Connectors as a page, and no app zoom in the Mac app (2026-12-04 to 12-05, AS-67–AS-74, decision 0063):** the owner answered 0062's open questions, then asked for the apps to be published:
- "yes, mac app shouldnt have the zoom ability on the app itself. make connectors movable tab like other tabs";
- "remember to publish the apps after all fixes".

The rules (N19–N21, Z3) are in the business repo's `plans/personal-agent/app-shell-interaction-rules.md`.

**Behind `OPENOX_MUSE_APP_SHELL`:**
- **Connectors is a page** (`connectors` in the arrangement):
  - a sidebar row with a grid icon, at the top of the rest at first (above Library);
  - it moves like the other pages: a drag, the Move menu, into Tabs and the tab bar;
  - `#/connectors` mounts the connectors directory Settings › Connectors shows (`mountConnectors`), with the page's own title, and ‹ in a category or on a connector's page.
  - The sidebar's Connectors section is gone.
  - A page new to a saved arrangement, or to a device's carried-over one, now joins the top of the rest instead of the end.
- **The Mac app doesn't zoom the app itself.** Each load asks it through the bridge (`appZoom(false)`, offered on Macs only):
  - no trackpad magnification and no smart zoom;
  - View has no Actual Size, Zoom In or Zoom Out, and their actions do nothing if a menu drawn earlier is used;
  - a zoomed window goes back to actual size.
  - Each new page lets the app zoom again, so with the gate off, or another Host, it zooms as before. Files, photos and diagrams still zoom on their own.
- **Host:** an arrangement may name `connectors`.
- **Gate off:** unchanged.

**Execution:**
- **Chromium** (`app-shell.test.ts`):
  - new AS-67, AS-67b, AS-68, AS-69 and AS-71;
  - AS-65 extended: with the gate off, no page, and the route is still 404;
  - AS-01/02, AS-05/64, AS-12, AS-38 and AS-61/62/63 updated for Connectors in the rest.
  - **Screenshot review:** the first page was wider than a phone, because the featured connectors' row set the column's width. Fixed; AS-67 checks the width once the page has slid in.
- **The Mac app (AS-72):** a QA build (`OX_NATIVE_BUNDLE_ID=com.openox.agent.qa`) with its own Host, read through a new DEBUG command, `zoom`: 9/9.
  - **Gate on:** no magnification, at actual size, and no zoom items in View; a zoomed window is back at actual size after a reload; a page that leaves gives the zoom back.
  - **Gate off:** as before.
  - **Found by it:** SwiftUI didn't redraw View's items from the commands' own body. They're now a view reading the model, and their actions check it.
- **Code review** found three problems:
  - **Coming back to the app, or a reconnect, rebuilt the page**, which cancelled a connection being set up. The page's directory now reads itself again instead (AS-67, AS-67b).
  - **Settings › Connectors opened over the page** picked up the page's stored connection and cancelled it when it closed. One directory at a time now owns the stored connection (AS-67b).
  - **The page didn't scroll to the top on a new view.** A new title now starts at the top, as in Settings. This can't fail a test in Chromium: each view is first drawn with its lists empty, which already brings the page to the top.
- **Mutations:** 14 on the web, 13 caught; the one left is the scroll reset above. Two native ones were also caught: the magnification switch, and giving the zoom back when a page leaves.
- **iPhone journey AS-73** (the real app on the Simulator, build 10, recorded, session evidence `journey-as8`), English light and Chinese dark: 18/18. It covered:
  - the row and the page;
  - a category and a connector, each with ‹;
  - Connectors dragged into full Tabs, with the last tab moving out;
  - the tab bar's grid icon, and its tab opening the page.
  - The frames were reviewed: the page fits the phone, and the featured row scrolls sideways.
- **Regression:** type check clean; `app-shell.test.ts` 47 pass, 3 skipped; the other eleven web and Host UI suites 121 pass; the workspace suite 366/368, and the two order-dependent tests pass alone.
- **Not run:** a physical iPhone and a real trackpad pinch. The pinch is read from the web view's settings, not performed, because the Mac is locked during these runs.

**The app shell, lock screen round: type at the Mac's own lock screen, and an Unlock from here that works the first time (2026-12-05, LS-01–LS-15, decision 0070):** the owner asked at 21:32 PT: "why do i need multiple times for unlocking the screen sometimes? why reland is able to use the mac's locking screen and user manually unlock it directly through the mac locking screen. but we are use the agent to unlock?"

**What the Host log showed (12-05):**
- Two `wrong_password` tries, refused in about 0.15 s by the check before typing (slips on the phone's keyboard).
- Two `not_unlocked`: the password was right and typed, but the Mac stayed locked, and the try straight after worked in about 3 s. The Mac app waited a fixed 1.2 s after waking the display, so keys were lost while the lock screen was still coming up.
- The black screen was OpenOx's own: the Host stopped capturing as the Mac locked (0049), on 0059's untested premise that macOS doesn't share the lock screen. A capture in the logged-in session shows it (except a secure screen saver). "Unlock from here" was the Mac app typing the person's password, not the AI.

**Behind `OPENOX_MUSE_APP_SHELL` with Mac unlock (`OPENOX_MAC_UNLOCK`) on, on a private connection:**
- **The Mac's own lock screen:** the Host goes on capturing a locked Mac for its viewers and wakes a sleeping display for them (at most every 20 s). As it locks, the old screen goes, the Host drops its last desktop picture, and frames of the first 800 ms are held back, each screen's newest shown after (a still lock screen sends one).
- **Watching:** nothing over the picture. The line above says "{Mac} is locked. Take control to type its password on its lock screen, or unlock it from here.", with Unlock from here beside Control.
- **In control:** a slim bar, "Locked. Type its password on the lock screen.", with Unlock from here (one line on a landscape phone and a laptop). Keys, taps and Return reach the lock screen. Text typed then is marked for the lock screen by the Host (encrypted connections only), and the Mac app types it with the keys of its layout.
- **Black for 3 s** (counted from when it went black): 0059's panel, saying the screen is dark, and nothing reaches the Mac. The lock screen coming back brings back the picture. While the Host is away (a lid closing locks and sleeps at once), the screen stays paused.
- **Unlock from here** (and the agent's saved password): the Host asks the Mac app to take care. It waits for the display (holding off App Nap), gives the lock screen time, clears the field (length + 8 Deletes), types and presses Return, and types once more if the Mac is still locked 4 s later. An unlock seen during that second try is the first try's, and the second stops at once. The Host waits 30 s.
- **Show and Hide** on the Mac password field, in the dialog and on the panel (hidden again whenever the panel comes back).
- **Not shown or typed at:** on a connection that isn't private, 0059's panel says why and is brought into view. With the app shell on and Mac unlock off, no picture while locked and unmarked text, as before. With the gate off, everything as before, including the Mac app's unlock (no `careful`).
- **Dialogs above the keyboard (rule D3):** found in the iPhone journey, where Unlock from here's Cancel and Unlock were under the keyboard. Every app-shell dialog now sits in the space above the keyboard while it's up, and rises with it.
- **Not done:** the login window after a restart (it needs a capture agent in the login window's session; its own decision).

**Execution:**
- **Test plan first:** the business repo's `plans/personal-agent/mac-unlock-plan.md`, fourth round (LS-01–LS-15 with steps and expected results), and the rules in `app-shell-interaction-rules.md`, section 13 (L1–L11).
- **Chromium** (`app-shell.test.ts`; the fixture's bridge can send a desktop, a lock screen or black, and like the Mac app send a picture only when it changes):
  - LS-01/02/09: capture, the wake, and the app shell without Mac unlock;
  - LS-03/04/06: watching, black, back, unlocked;
  - LS-03c: one still frame, a device opening a locked Mac, no desktop replayed;
  - LS-05/07: control, the marked text, ⌘ let go at the lock, Show and Hide, and LS-07b (the dialog above the keyboard, through the page's own keyboard measure);
  - LS-09b: gate off;
  - LS-12: landscape Chinese dark and a laptop;
  - LS-13: lock and sleep at once.
- **Remote-control suite:** MU-29 follows the fallback (its bridge sends black while locked), asserts `careful`, and covers LS-11 (plain HTTP from another address with a lit lock screen: the panel, nothing typed reaches the Mac).
- **Computer-use suite:** LS-15 (`careful` on both unlocks with the app shell), and none with the gate off (MU-01, MU-04).
- **WebKit** (Playwright): LS-03/04/06, LS-03c, LS-12 and LS-13 pass. WebKit's pixel reading tells the lock screen from black.
- **iPhone journey LS-14** (the real app on the Simulator, build 11, recorded, session evidence `journey-ls`), English light and Chinese dark: 25/25.
  - It covers the line and Unlock from here while watching, with no dark panel 4 s later (the synthetic Mac sends its lock screen once, as the Mac app does).
  - It covers the bar in control and the text reaching the Mac marked for its lock screen.
  - It covers the dialog above the keyboard, Show and Hide, unlocking (with `careful`), the dark panel and Done.
  - The frames show the dialog rising with the keyboard in about 0.2 s.
- **Mac QA** (`com.openox.agent.qa`, DEBUG, no real lock and no keys posted): 11/11.
  - Marked text as layout keys (US: 0, Shift+11, 18), unmarked as before.
  - A pretend lock screen opening after one Return (tries=1), two (tries=2), never (not_unlocked after about 4 + 8 s), or during the second try (tries=1, the second stops).
  - Without `careful`, the old way.
- **Screens reviewed:** the card with the lock screen, Control and Unlock from here; the dark panel with Show; the control bar at 390, 844 × 390 (Chinese, dark) and 1280; the dialog with Hide; the plain-HTTP panel.
  - The review moved the bar from over the small card picture to control only (it covered the lock screen's middle).
  - It replaced the card's old "Unlock it to see the screen" line.
  - It brings the plain-HTTP panel's explanation into view.
- **Code review** found six problems, each fixed with a case that fails without it:
  - the lock screen shown and typed at with the app shell but Mac unlock off, on any connection, and the Mac app's typing not gated (LS-01, LS-08);
  - a still lock screen's only frame dropped in the first 800 ms, ending in the dark panel (LS-03c);
  - the lock decision redrawing the screen while the Host was away (LS-13);
  - a slow first try's unlock taken for someone else's, which skipped 0058's relock (LS-08);
  - Show left on for the next panel (LS-05);
  - the gate-off line after control (LS-09b).
- **Mutations:** 42 web and Host and 4 native (each rebuilt and checked with the Mac QA), all caught.
  - One survived at first: letting go of held keys at the lock, which MU-29 covered only through the panel's own release (its bridge sends black). LS-05 now holds ⌘ before a lit lock screen.
  - Not covered by a case (no test can trigger them): a pixel read that throws (it shows the picture), and a check still running across an unlock and relock.
- **Regression:** type check clean.
  - App shell and computer use: 126 pass, 4 skipped (the capture runs). The one failure was LS-07b's first form, which set the keyboard's mark by hand; the page's own keyboard code cleared it under load, so the case now drives that code (3/3).
  - The other UI suites: 121 pass. LS-15 failed once in the full run, because the Host hadn't yet heard the Mac was locked again; it now waits for that (3/3, then passing in the full computer-use run).
  - Workspace: 366/368, and the two order-dependent tests (Provider functions, Folder searches) pass alone.
- **Not run:** a real locked Mac (LS-10, the owner): whether its lock screen is captured, whether the wake lights a sleeping display while locked, and typing the password at it from the iPhone.

**The app shell, screen sharing round: Trackpad or Touch, a pointer you can see, and one bar with words (2026-12-05, SS-01–SS-15, decision 0069):** the owner asked at 19:02 PT: "i as a user want to move the pad or using the mouse actions when it is zoomed, and there are so many icons buttons in the bottom of the screensharing, should we reorganize them? … rethink of screen sharing features and how they should be showing in the uiux", and at 19:17 PT: "ok go with your plan".

**The review** (screens at 390, 844 × 390 and 1280; watching, controlling, zoomed, with the keys panel and More):
- zoomed, one finger tapped, panned, dragged or right-clicked by timing alone;
- no hover and no double-click by touch (a double tap sent two first clicks), and the finger covered its target;
- unzoomed, a one-finger swipe dragged;
- seven unlabelled icons on a phone, three of them for Spaces and Mission Control, and a separate zoom pill;
- the keys panel covered a phone in landscape.

The rules (S1–S16) and the research on other remote-desktop apps are in the business repo (`plans/personal-agent/app-shell-interaction-rules.md`, section 12; `notes/2026-12-05-remote-desktop-touch-patterns.md`).

**Behind `OPENOX_MUSE_APP_SHELL`, in full-screen control:**
- **Two ways a finger works** (`web/screen-gestures.ts`), named in the bar and kept on each device:
  - **Trackpad** (the default): one finger moves a drawn pointer from wherever it lands, further when quick, within the Mac's screens and across its displays. Tap clicks at the pointer, double tap double-clicks, a two-finger tap right-clicks, and tap-then-slide drags. Two fingers scroll at the pointer; zoomed, the view follows the pointer near its edges.
  - **Touch:** a tap clicks where it lands and a double tap double-clicks there. A held finger shows a ring (and a haptic), then right-clicks on lift or drags when it moves. One finger scrolls, or moves a zoomed view, and never drags; two fingers scroll; a two-finger tap right-clicks between them.
  - **Either way:** a pinch only zooms. The page reads touches into mouse and scroll events itself, so the Host and the Mac app are unchanged.
- **One bar with words:** Done (set apart), Trackpad or Touch (not with a mouse), Keyboard, Zoom (2× around the pointer or the middle, the percent when zoomed, instead of the floating pill), and Mac. Words sit under the icons on a phone and beside them when wide. The first control on a touch device shows its way's tip with Got it; a switch shows the other's for 4 s.
- **Keyboard:** the device's keyboard with one keys row above it (esc, tab, ⌘ ⌥ ⌃ ⇧, the arrows, fn for F1–F12 and forward delete), sharing a phone's width. A computer gets only the row. A modifier tapped once goes with the next key, click or text, then lets go; double-tapped, it stays (with a dot) until tapped again.
- **Mac:** a sheet on phones, a menu when wide, with Mission Control, Previous and Next desktop, Switch app (⌘ kept for Tab), Spotlight, Show Desktop and Leave full screen, each with its shortcut. It adds Screens with two or more displays where one can be shown alone, and Gestures (both ways, the current one first) on touch screens.
- **Nothing stays pressed:** when control ends or the view closes, a drag under way is let go, and releases already queued (a tap's release, a modifier let go) still go in order behind what's on its way. A mouse click lets go of a one-click modifier too.
- **Gate off:** 0055's toolbar and keys panel, and touches sent to the Host as before.

**Execution:**
- **Test plan first:** every case with its steps and expected result is in the business repo's `plans/personal-agent/muse-app-shell-plan.md` (Screen sharing round, Test plan, A–H).
- **Chromium** (`app-shell.test.ts`, Chromium's touch input through CDP):
  - SS-01/02/14 (the bar, tips, the way kept, the gate off);
  - SS-03–07 (Trackpad);
  - SS-05b and SS-05c (releases when control ends, also on a slow link);
  - SS-06b (WebKit's own gesture events);
  - SS-08–10 (Touch and Zoom);
  - SS-11/12 (Keyboard and modifiers, a mouse ⌘-click included);
  - SS-13 and SS-13c (the Mac sheet, Gestures, two displays).
  - Z4-05 now checks the bar's Zoom in control. CS-10's check of a request's arrival waits for it rather than assuming it (it failed once under load).
  - A capture case (`OPENOX_APP_SHELL_CAPTURE=screen`) shows the screens before and after.
  - Result: 79 pass, 4 skipped (the capture runs).
- **iPhone journey SS-15** (the real app on the Simulator, build 11, recorded, session evidence `journey-ss`), English light and Chinese dark: 28/28. It covers the bar and its words, the first tip, a swipe moving the Mac's pointer and a tap clicking where it is, Touch clicking where it's tapped, the keyboard with the keys row, the Mac sheet and Gestures, 200 %, and Done. The frames were reviewed. Text recognition can miss the bar's white words when nothing else is on screen, so the journey finds the bar's items by their accessibility labels.
- **Found by the screenshot review:**
  - the keys row hid keys past a phone's edge;
  - the Gestures sheet had no inner margins;
  - Gestures was offered with a mouse;
  - Leave full screen had a chevron;
  - in the iPhone app the drawn pointer's CSS shadow left trails, so it's now drawn in the SVG.
- **Code review** found four problems, each with a case that fails without its fix:
  - ending control could drop a queued release (a Mac button or ⌘ left pressed; SS-05c);
  - WebKit's gesture events zoomed a touch pinch twice and could leave a scroll zoomed (SS-06b);
  - a display picked on a phone held taps and the pointer after the layout showed both (SS-13c);
  - a mouse click didn't let go of a one-click modifier (SS-11/12).
- **Mutations:** 52, all caught. Two survived at first: an allowance in `send()` for releases after control ends, which no path reached because every release is queued while control is still on (removed; the queue going on sending them is what matters, and its mutation is caught), and the floating pill's check, which only matters after a zoom while watching (now also run against Z4-05).
- **Regression:** type check clean; the other eleven web and Host UI suites 121 pass (MU-29 now opens the keys row with Keyboard, and LP-01/02/04 needed the new file staged, since the Mac bundle takes only tracked files); the workspace suite 366/368, and the two order-dependent tests (Provider functions, Folder searches) pass alone.
- **Not run:** a physical iPhone (feel of the pointer's speed, haptics), a real two-finger pinch in the iPhone app (the Simulator can't do two fingers), and a real Mac.

**The app shell, ninth round: one connection status, the app usable while the Host is away, and trackpad zoom for screen sharing (2026-12-05, CS-00–CS-21, Z4-01–Z4-05, decision 0064):** the owner sent a recording from 11:52 PT, made while the MacBook slept with its lid closed (11:23–12:28 PT). The phone showed a raw "Fetch is aborted" read-receipt card, "Reconnecting to the Host…", two "That didn't work" toasts that followed into the "+" sheet, and "Thinking" with only Stop. The owner asked:
- "in the mac app, it needs trackpad zoom for screen sharing";
- "there are too many error bars, and displaying multiple places but not clear to user whats going on, it should clearly discribe the issue and tell user how to fix, the details of the solution or the error can be showing in the "Computer" tab, and user can nav to the tab by hiting the error";
- "is it able that we can keep working on the agent when it is offline".

The rules (C1–C13, Z4) are in the business repo's `plans/personal-agent/app-shell-interaction-rules.md`, section 10.

**Behind `OPENOX_MUSE_APP_SHELL`:**
- **One connection status** (`web/connection.ts`, `web/connection-ui.ts`). The event stream, its new `ping` event, failed requests, the Mac's own sleep notice and the apps' `probe()` feed one model:
  - nothing for 4 s, then a grey "Reconnecting…" pill, then from 10 s (or at once when the cause is certain) an amber pill with the cause: "Your Mac is asleep", "You're offline", "Tailscale is off on this iPhone", "OpenOx isn't running on your Mac" or "Can't reach your Mac";
  - "Connected" for 2 s on return;
  - the pill opens the Computer tab, whose Connection card comes first: the cause, since when and why (lid closed, on battery), what still works, numbered steps, Try again, Switch Host in the apps, and Details (address, route, last contact, last check, last error). Without a Computer tab, a sheet shows the same card.
- **Quiet failures:** network failures while the Host is away are the pill's to report, with no toast or inline error and no raw text; WebKit's "Fetch is aborted", timeouts and 502–504 count. A failure while all looked well is checked first: if the Host answers, only a change someone asked for says "That didn't go through". A change asked for while the Host is away fails at once and says so once, with a way to the Computer tab. Read receipts that can't reach the Host leave no card; they go again when it's back.
- **The chat while away:** the header says Offline, never Thinking; the button is Send, not Stop. Messages wait on the device (`ox.queue.<host>.<profile>`, kept across reloads) as "Waiting to send" bubbles with Cancel. They go once each, in order, with the Host's request ids: "Sending…" while on their way, held while their chat works, tried again after a 503 or a network failure, and dropped after a workspace reset. A message sent just after the Host is back waits behind them.
- **What needs the Host while away** is shown greyed with the reason: "+" (with one line), voice, card buttons ("Answer when your Mac is back"), reactions, Reply and Try again. The long-press menu keeps Copy and Select.
- **Pages** keep what they showed. The client keeps the last answer to each page's reads in memory (Feed, Ideas, Goals, Library, Spaces, Files, Connectors and the rest; at most 80, gone on sign-out) and gives it back when the Host can't be reached, so a page opened again while away still shows it. A part never loaded says, in grey, "It'll be here when your Mac is back. Tap the status at the top to see why." Pages make room for the pill under the header. Screen sharing pauses with the reason, and full-screen control closes. Coming back, pages read everything again in place, settings first.
- **The Mac's sleep notice** (`macOS/PowerWatch.swift`): the Mac app tells its Host before sleeping (lid, idle, chosen or low battery; on power or battery) and on waking. The Host passes it to every device as a `host` event and logs it, and the Computer tab keeps a line about the last interruption. OpenOx closing says so too.
- **Keep your Mac awake while it's plugged in** (Computer tab, off by default, any paired device): the Mac app holds a PreventUserIdleSystemSleep assertion only while on power.
- **Trackpad zoom for screen sharing (Z4):** a pinch (WebKit's gesture events in Safari and the Mac app, Ctrl with the wheel elsewhere) zooms the shared screen 1×–6× around the pointer and never reaches the Mac. Watching, a scroll moves a zoomed screen and leaves the page to scroll at the whole screen. Controlling, a scroll goes to the Mac, ⌥ with a scroll moves around, and the view follows the pointer near its edges. ⌘+, ⌘− and ⌘0 work, and a bar shows − / percent / + while zoomed.
- **Apps, build 11:** `openoxNative.probe()` (`Shared/NativeProbe.swift`) says why the Host can't be reached, from the app's own check: offline, Tailscale, refused, timeout, address or identity. Mac only: the sleep notice, Keep awake, and a DEBUG `power` command.
- **Host:** with the gate, the keep-alive is a `ping` event; settings carry `host.platform`; `/api/computer` and its `keep-awake` route are reachable with the app shell alone; on a Mac the computer bridge exists with the app shell alone.
- **Gate off:** unchanged (CS-05; the error wording on the Computer page and screen sharing is unchanged too).

**Execution:**
- **Test plan first:** every case, with its steps and expected result, is in the business repo's `plans/personal-agent/muse-app-shell-plan.md` (Ninth round, Test plan, sections A–J). It was written before the end-to-end runs and added CS-13–CS-21, Z4-04 and Z4-05 for the cases the first set missed.
- **Chromium** (`app-shell.test.ts`): new CS-00 (the model with a fake clock), CS-01–CS-06, CS-09–CS-21, Z4-01, Z4-04 and Z4-05. AS-17, AS-43/48 and AS-68 were updated: the taller overview card moved AS-17's pinch onto the tab bar; the pill replaced the banner AS-43/48 measured; AS-68 now waits for its save. The synthetic Mac bridge connects again when the Host starts again, as the app does. 70 pass, 3 skipped (the capture runs).
- **The Mac app** (CS-08, Z4-02; a QA build with its own Host): 17/17. The DEBUG sleep notice reaches the Host and its log; Keep awake holds and releases the assertion, lets it go when the Host stops and asks for it again when the Host starts; `probe()` answers; magnification stays off; the page has GestureEvent.
- **iPhone journey CS-07** (the real app on the Simulator, build 11, recorded, session evidence `journey-r9`), English light and Chinese dark: 23/23. It covered the sleep notice, then the Host stopping; the pill; the Connection card; a message queued and sent once on return; and the Host closing with no notice, which the app's own probe names "OpenOx isn't running on your Mac", with the Computer tab's title clear of the pill. The frames were reviewed. Taps on the glass pill use its accessibility frame: text recognition can run its words into a message showing through it.
- **Found by the test plan's new cases:** a page opened again while away lost what it had shown, and the Feed showed its own error (now the read cache, and the Feed leaves a lost connection to the pill); page lines while away were red and pointed nowhere (now grey, with where to look).
- **Screenshot review:** the pill covered page titles, and its chevron pointed up. A page opened while away showed "Loading…" and its screen sharing an empty stage. The overview and screen cards still said Connected and On. All fixed.
- **Found by the tests:** the interruption was recorded after its cause was cleared; one change emitted twice; a stream retrying every 3 s redrew the pill.
- **Code review** (two passes) found eight problems, each with a case that fails without its fix:
  - a device signed out from elsewhere couldn't pair again until a reload (CS-09);
  - queued messages could be sent into a reset workspace (CS-11);
  - a stale health check marked a recovered connection lost again;
  - a 409 loop, and no retry after a 503 or network failure (CS-10);
  - Cancel during sending (CS-10);
  - the Computer tab kept Offline after some returns;
  - error wording changed with the gate off;
  - a message sent right after the return jumped the queue (CS-12).
- **Mutations:** 47, all caught. One survived at first: CS-17's skill step used a built-in skill, which a slash doesn't start, and the reply before it hadn't closed, so the reply's refusal answered for it. The case now uses the person's own skill, chosen from the list and typed, and checks the reply closes.
- **Regression:** type check clean; the other eleven web and Host UI suites 121 pass; the workspace suite 366/368, and the two order-dependent tests (Provider functions, Folder searches) pass alone.
- **Not run:** a physical iPhone; a real trackpad pinch and a real lid close (owner check Z4-03); the native probe's failure kinds (exercised through the page's stub).

**Uploads, fifth round (2026-12-04, AS-35, decision 0056):** the owner asked: "Increase the OpenOx file upload size limit (to at least 1 GB) so video recordings and large files aren't blocked." An iPhone screen recording had failed with "File exceeds size limit": the Host let audio and video in up to 200 MB, but its file store refused anything over 32 MiB.
- **Limit:** with `OPENOX_MUSE_APP_SHELL`, a chat attachment of any type, and a Files upload into the Profile, can be up to 1 GiB. Folders shared from the computer keep 32 MiB. Over 1 GiB is refused with "Files are limited to 1 GiB", from the declared size or as soon as the bytes pass it. A refused or abandoned upload leaves nothing behind.
- **Host:** the body streams to a staging file, then is published like any other write. A file of 200 KiB or less takes the old path, so text is still decoded. The server accepts bodies up to 1.25 GiB so the Host's own message is shown; every other route keeps its own limit.
- **Web:** each file shows a chip with its name, percentage and a thin bar, then becomes the attachment. A file over 1 GiB is refused before it uploads.
- **Gate off:** unchanged, including the 32 MiB store limit, the 210 MiB server limit and the plain Uploading… chip.
- **After upload:** the model gets the attachment's path, not its bytes, and downloads stream. Readers keep their limits: Profile reads 32 MiB, media tools 200 MiB, conversation export 32 MiB a file; Data controls refuse a content operation while a file over 32 MiB exists.
- **Tests:** AS-35a–e (`linux-host-uploads.test.ts`) and AS-35f (Chromium, `app-shell.test.ts`). AS-35a pins the gate-off behaviour; the others failed before the change.
- **Not run:** a large file from the iPhone app's pickers (the build 9 journey uploaded a photo from disk, AS-36) and a physical device.

## Computer use packet CU (decision 0049, planned)

`OPENOX_COMPUTER_USE` (default off; needs the remote-control bridge). The agent uses desktop apps with the Browser rules (0045). The tools mirror browser jobs: `ox.computer.observe`, `ox.computer.act` and `ox.computer.open_app`. The bridge gains request and reply messages with IDs. The design and full steps are in the business repository's computer control plan. C1 (the Host side) and C2/C3 (rules, visibility and interruptions) results are in the execution record below.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CU-01 | Gate off | No `ox.computer.*` tools; browser tools unchanged; computer-use endpoints 404 |
| CU-02/03 | Gate on; no bridge, then a missing permission | Tools say why (OpenOx not running on the Mac; Screen Recording or Accessibility missing). Nothing is captured or sent, and no other machine is used |
| CU-04 | Fixture desktop; observe | Front app, window and a bounded outline with element IDs. Secure fields have no value. The screenshot goes to the model for this call only |
| CU-05 | User-started chat: open QA Notes, click, type, Return | No cards; the bridge receives exactly those steps; each step is logged with the app |
| CU-06 | Send in QA Mail, by label and by `commits` | One card naming the app. Approve sends once, Deny nothing, and "I'll do it myself" hands over (`handedOff`) |
| CU-07 | Move to Trash, Terminal Return, System Settings, an installer | Each asks before anything reaches the bridge |
| CU-08 | A password field | Never typed by the model; handed over; no secret in the chat or the logs |
| CU-09 | App policy: Block, Ask and allow-list | Enforced before every action, including after the front app changes |
| CU-10 | Any action | The Activity tab and the log name the app in front and the chat |
| CU-11/12/13 | Agent working; Stop at the Mac; local mouse or keys; take over from a paired device | "OpenOx is using this Mac · Stop". Stop returns `stopped`; local input pauses with Continue; take-over pauses and hand-back resumes |
| CU-14 | Turn-on screen; a cloud model | Says the provider sees screenshots and the outline during tasks; nothing is sent outside a task |
| CU-15 | Browser jobs and computer use both on | Website tasks stay in the Host browser; desktop tasks use the computer tools; rules unchanged |
| CU-16 | All clients | Cards, the paused state and the Desktop view in the browser, iPhone and Mac apps, EN/ZH, light/dark (0048) |

## Computer use execution record

C1, the Host side (2026-12-03, branch `computer-use-c1`): `computer-use.test.ts` runs an in-process Host with the scripted model and a synthetic bridge whose fixture desktop has QA Notes, QA Mail, QA Vault (a secure field and a code field) and a 200-element app. Its 6 cases pass:
- **CU-01:** without the gate there are no `ox.computer.*` tools, no bridge secret and no `/api/computer*`. With it only the three tools join, the other tools are unchanged, and the remote-control endpoints stay 404 unless `OPENOX_REMOTE_CONTROL` is on.
- **CU-02/03:** the tools say "OpenOx isn't running on <Host>", name Screen Recording (observe) or Accessibility (act, open_app), or say the Mac is locked, and nothing reaches the bridge. A bridge lost during a step is reported as uncertain.
- **CU-04:** the front app, window and an outline capped at 150 elements and marked `truncated`; secure and code fields carry no value. The screenshot joins the model's requests only until the next observe and only in that task, and is never written to disk.
- **CU-05/10:** no cards; the bridge receives exactly the open-app, observe, click, typed text and Return. Each log line names the chat, app and bundle ID, with only the typed text's length.
- **CU-06:** one "Confirm in QA Mail" card, by the Send label and by `commits`. Approve sends once, Deny sends nothing, and Approval history records both.
- **CU-08:** typing or a character key into a secure or code field is refused before the bridge, also after clicking it or at its point. A secure field focused before any observe is refused by the bridge (`secure_field`). No secret reaches the results, the model or the logs.

**Regression checks:** remote control 3/3, browser jobs 37/37 (BT-01 once timed out waiting for the viewer frame under load, then passed alone and in a full rerun), browser 16/16. Lint shows only the base's 10 typecheck errors.

C2 and C3, rules, visibility and interruptions (2026-12-03, branch `computer-use-c2c3` on `personal-agent` `4f695f70`): the fixture desktop gains Finder, Terminal, System Settings and an installer, and `computer-use.test.ts` runs 13 cases (12 protocol, 1 browser), all passing:
- **CU-14:** computer use is also a per-Host setting (`computerUse`), off by default and changed only from This Mac (`PUT /api/computer/agent`; other devices get 403 and read the state). While it's off no `ox.computer.*` tool is offered and a call says so; turning it off ends a running task. On This Mac, Settings › Host and connections has "Let OpenOx use this Mac", whose confirmation says the chat's model provider sees screenshots and an outline of the screen only while it works on a task. Nothing reaches the model or the bridge outside a task.
- **CU-07:** Move to Trash in Finder (by its English or Chinese label, or ⌘⌫), Return or a typed newline in a terminal app (widened by the review fixes below), any step in System Settings, and opening or acting in an installer each show one "Confirm in <app>" card (Approve once / Deny) before anything reaches the bridge.
- **CU-09:** `computerUseApps` (`all` or `allowlist`, with `allow`, `ask` or `block` per bundle ID) is read at `/api/computer/agent/apps` and set there from This Mac. It is checked before every step against the target's app and the app in front, also after a step brings another app forward. Block and apps outside an allow-list are refused with the reason (an observe of one returns nothing); Ask shows a card. With a policy, `open_app` first asks the bridge which app it would open (`resolve`).
- **CU-06/08:** commit cards add "I'll do it myself", and typing into a secure or code field (or one the bridge reports secure) hands the field over. A "Your turn in <app>" card asks the person to do the step on the Mac or from the Desktop page (Open Desktop opens it in control mode), then Done. The tool returns `handedOff`, and the agent observes again. No secret is in the chat, the results or the log.
- **CU-11:** while a chat's computer task runs, the bridge gets `{type:"agent", on:true, chat}`, and `on:false` when the task ends, stops or computer use is turned off. One chat uses the Mac at a time. Stop at the Mac (`agent-stop`) answers the pending step and every later step of that task with `stopped`, withdraws a waiting card, and the chat shows "Stopped at <Host>."; the person's next request may use the Mac again.
- **CU-12/13:** the bridge's `local-input`, or a paired device taking control on the Desktop page (`PUT /api/computer/screen/control`, or its input), pauses the agent before its next step: "Paused while you use the Mac" with Continue. Nothing is sent until then, the step returns `paused`, and the agent observes again. Input while a card waits is the person answering it. Continue while a device is still in control asks again.
- **CU-10:** each step, hand-over, pause and stop is listed newest first in the agent panel's Activity ("On <Host>"), with the app and the chat (`GET /api/computer/agent`); with rich pages the status under the avatar reads "Using the Mac".
- **UI (browser):** on This Mac, the turn-on row and its dialog; on a paired device, the read-only row, the hand-over card with Open Desktop and Done, and the Activity list (all at 1280, English, light); and the paused card (390, Chinese, dark). Each renders and answers.

**Review fixes (2026-12-03, same branch):** an independent review of `4f695f70..56c6962f` found steps that could reach an app other than the one the rules checked. `computer-use.test.ts` now runs 20 cases (19 protocol, 1 browser), and each new or changed case fails on the reviewed code:
- In a terminal, every key except characters, arrows, Tab and Backspace asks "Run a command" (⌃M, ⌃J, ⌃O, Option, Command, Escape and function keys, ⌘V), and so does typed text with any control character.
- Each request starts without knowing the app in front: point and key steps wait for an observe or `open_app`, and a hand-over or Continue forgets the app again. `open_app`, or a step that brings another app forward, drops the old element IDs and screenshot, and the category rules check both the observed app and the app in front.
- Every step carries the process ID of the app it was checked against. The bridge refuses the step when another app is in front (`front_changed`), when a point is in another app's window (`other_app`) or when it is in OpenOx itself (`own_app`), and the agent observes again. After a card, which may have been answered at the Mac and brought OpenOx forward, the step asks the bridge to bring its app back first; if it can't, the step is refused without asking again.
- The bridge refuses a drag that ends on the Dock's Trash unless it was approved; the Host then asks "Delete files", and only an approved drag reaches the Trash.
- A single character or ⌘V into a secure field hands the field over, like typing.
- Stop at the Mac frees it for other chats at once. The stopped chat stays stopped, automatic follow-ups included, until the person writes again.
- The Mac's menu bar item, the Activity rows and the Activity's "Working in …" line name the chat the person sees: Main chat (localized; `mainChat` in the bridge message and the API), or the chat's current title, refreshed at every step. Each row's chat stays on one line, with an ellipsis.

**Re-review fixes (2026-12-03, same branch):** a re-review of `56c6962f..ef2942d5` confirmed those fixes and found three more. `computer-use.test.ts` now runs 21 cases (20 protocol, 1 browser); the new case and the three changed ones (CU-11, CU-14 and the Trash drag case) fail on `ef2942d5`:
- A chat's computer steps run one at a time, in order. A call made while another is running, for example from the same script, waits for it, so no other step runs while a card is open: the agent can't use another app to answer its own card. A queued call whose run stops never starts.
- When Stop at the Mac, turning computer use off or the run stopping cancels a step, the Host sends the bridge `{type:"cancel", id}`. The bridge now handles messages while a command runs, and refuses with `stopped` before any further input: after bringing the app back, after the click that focuses a field, and before a drag lets go. The Mac's own Stop and a lost Host connection count too.
- The bridge also checks where a drag would end: in another regular app's window it refuses (`drop_other_app`, "The drag would end in …'s window"), and in OpenOx it answers `own_app`.

For this round, run one at a time: computer use 21/21 and remote control 7/7. Typecheck shows only the base's 10 errors. Clean builds of OpenOxMac and OpenOxiOS succeed with no new warnings. The browser, browser-jobs and workspace suites weren't rerun; the Host changes are confined to computer use.

**The Mac app (built, not run):** "OpenOx is using this Mac · Stop" (OpenOx 正在使用这台 Mac · 停止) floats below any remote-control notice, and the menu bar item shows it with the chat and Stop, which sends `agent-stop`. Events the bridge posts carry a marker (`eventSourceUserData`). While a task runs, a listen-only event tap reports other mouse and key events as `local-input`, at most once a second and without what was typed or where. The tap needs Accessibility, which computer use needs anyway; macOS hides keystrokes from taps while a secure text field has focus, so only the mouse pauses then. `open_app` can `resolve` an app without opening it. Agent steps still target the main display (0052). From the review fixes, the bridge acts only while the checked process is in front; after a card it first brings that app back (activation, then Launch Services). It refuses a point in another regular app's window or in OpenOx (the Dock, menu bar extras and other system UI are allowed), lets go where a drag began when it would end on the Trash unapproved, and checks for a secure field before a single key or paste. From the re-review fixes, it refuses a drag that would end in another app's window, runs commands one at a time while still reading the Host's messages, and drops a cancelled or stopped step before any further input.

**Regression checks:** remote control 7/7 (with RC-15–18), browser jobs 37/37, browser 16/16, and the workspace's `RC-1|NA-|NT-08` subset 7/7 (NA-25/27's Tailscale case failed once while another suite ran alongside, then passed alone and in a full rerun). Typecheck shows only the base's 10 errors. OpenOxMac and OpenOxiOS build. After the review fixes, with the suites run one at a time: computer use 20/20, remote control 7/7, browser 16/16, browser jobs 37/37 and the workspace subset 7/7. BT-01 and NA-25/27's Tailscale case each failed once in a full run while other agents' tests shared this Mac; both passed alone and in a full rerun. Typecheck still shows only the base's 10 errors. Clean builds of OpenOxMac and OpenOxiOS succeed, and their only warnings are older deprecations in files this work doesn't touch.

**Not run (needs the owner at the Mac):** the real bridge with permissions (the notice and menu bar item during a task, Stop, local input through the event tap, `resolve`, and from the review fixes the front check, bringing the app back after a card, the point, drop and Trash checks, cancel and Stop during a step, and the Main chat label), CU-15 and CU-16 (iPhone and Mac app screenshots).

**Coordinator checks on `6637f326` (2026-12-03):**
- **Real-model journey:** Gemini 3.8 Flash on Vertex, through a temporary credential copy that was deleted afterwards.
  - **Setup:** an isolated in-process Host with the owner's gates plus `OPENOX_COMPUTER_USE`, and a synthetic bridge whose fixture desktop renders QA Notes and QA Mail, with no real app or screen. Playwright drives it as This Mac at 1280 and records video.
  - **Flow:**
    - This Mac turns computer use on after the dialog;
    - "Add "Buy lemons" to my grocery note in QA Notes" finishes in a few steps with no card, and the note reads "Eggs", "Buy lemons";
    - "send the reply to Ada" asks one "Confirm in QA Mail" card, which is approved in the page; the click on Send then reaches the bridge, and the agent checks the Inbox before answering;
    - Activity names Main chat.
  - **Result:** 11/11 pass in round 4, on the final code.
  - **Found on the way:**
    - Activity and the Mac menu named the Main chat by its first request (fixed in `beaed605` and `95c70798`).
    - When a fixture screen didn't change after a step, the model asked to read the Host's diagnostic logs to confirm; with a fixture that behaves like real apps, it didn't.
- **Mac bridge** (QA build against a Host double, on a locked Mac):
  - the agent notice and its menu ("OpenOx is using this Mac", "In “Main chat”", Stop), stacked under the remote-control notice;
  - no input watching without Accessibility, and `locked` refusals;
  - Chinese ("OpenOx 正在使用这台 Mac", "在“主对话”中", "停止").
  - **Result:** 14/14; the notices are rendered and reviewed.
- **Suites:**
  - **Full `linux-host-workspace.test.ts` on `ef2942d5`:** 363/367. Of the four failures, Provider functions, Folder searches and NA-25/27 also fail or flake in the full run on `4f695f70` and pass alone. MP-21 passes alone on `ef2942d5` and on the final tip.
  - **On the final tip:** browser 16/16; browser jobs 36/37, where BT-01 timed out under load and passed alone; the workspace's `RC-1|NA-|NT-08|MP-21` subset 8/8.
- **Open, for the owner to decide:** in a later step with no card open, the agent could still open OpenOx's own web page in a browser app and change its settings. Only the native app counts as OpenOx itself.

**Computer use on the owner's Mac (2026-12-03, 10:20 PT, installed `5f9f5af8`):** the owner's Host, the installed app's bridge and the owner's default model (Gemini 3.8 Flash; the owner agreed that it sees screenshots during these tasks). Everything happened in a TextEdit note the test created in /tmp, in a temporary side chat that was deleted afterwards. This Mac turned "Let OpenOx use this Mac" on for the run and off again.
- **A, add a line and save:** "Lemons" was added at the end and saved with no card. The Mac showed "OpenOx is using this Mac" with Stop while it worked, and the Mac's own Desktop page said what it was using the Mac for. The notice closed at the end.
- **B, Stop at the Mac:** pressing Stop on that notice mid-task ended the task. The chat says "Stopped at Percy's Mac.", and nothing more was typed afterwards.
- **C, local input:** a mouse move that OpenOx didn't make paused the agent with "Paused while you use the Mac" (Open Desktop, Continue, Cancel). Continue resumed it, and "Pears" was added and saved.
- **Result:** 15/15 pass.
- **Seen:**
  - Task A took 36 steps, because the model looks at the screen again after nearly every action. Returning the new state from each step would roughly halve that.
  - The Desktop page's "using this Mac for “…”" quotes a long chat title cut mid-word, with no ellipsis; the chat title itself is cut without one.

## Computer steps without cards packet CT (decision 0093; gate `OPENOX_COMPUTER_TRUST`, default off)

`OPENOX_COMPUTER_TRUST` needs `OPENOX_COMPUTER_USE`. On the computer the Host runs on, the agent's steps run without a card except running or stopping something in a terminal (pasting into one too), changing a system setting, deleting for good, installing, final steps and the person's own app rules. The first four and moving to the Trash are permissions in Settings > Permissions > Manage > Computer, changed from any paired device; an app's choice there can only make the Mac's own rule stricter. Host cases run `computer-use.test.ts`'s in-process Host with the scripted model and the synthetic bridge (Finder, Terminal, System Settings, the installer, QA Mail, QA Vault); page cases run `computer-page.test.ts` in Chromium. The design, copy and test plan are in the business repository's computer control plan.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CT-01 | Gate off: CU-07's steps, the Permissions page, the act tool's description | CU-07's cards unchanged; no Computer group (CT-07, CT-08b); the description as before (CT-06); no new state kept |
| CT-02/03 | Gate on, Terminal: switching windows and tabs, new tabs, copying, arrows, line editing, typing, clicks; then Return, a typed line break, ⌃C and the other stop keys, ⌘W, ⌘Q, Terminate, pasting, another ⌃ key | The first group reaches the bridge in order with no card, each recorded as allowed; each of the rest asks once ("Run a command", "Stop what's running", "Close a window or tab", "Quit {app}", "Paste into the command line", "Press ⌃X"); Deny sends nothing |
| CT-03b / CT-03c | Gate on: what the card shows for a command | The whole command only when the Host knows the whole line (a new tab, after ⌃C, or after a plainly finished command); otherwise "Run what's on the command line" with the end the agent typed after "…"; anything that edits, moves the cursor, completes or targets another window, or the person's use, makes the line unknown; commands up to 1,000 characters whole; tabs and invisible format characters shown |
| CT-04 / CT-04b | Gate on, System Settings: the sidebar, scrolling, search, "…" buttons; then switches, pop-ups, Add, a bare point, typing into a field, a drag, Space; keys with the focus the Mac app reports | Looking around runs; each change asks "Change a system setting" once; a key is judged by the real focus, not the element the step names; not knowing the focus, a key asks |
| CT-05 | Gate on, Finder: Move to Trash, ⌘⌫, dragging to the Trash (which the Mac app refuses until marked); Empty Trash, ⌘⇧⌫, Delete Immediately…, ⌘⌥⌫; ⌘D, Return and "Empty" while Finder's "deleted immediately" question may be up | Moving to the Trash runs (the drag again with `trash: true`), recorded as allowed by the default; each of the rest asks "Delete files for good" once, Delete Immediately… with I'll do it myself |
| CT-06 / CT-06b | Gate on: an installer, Send in QA Mail, a password field, apps set to Ask and Block; Return with a Send button named | As before: the install card, the final step's card with I'll do it myself, the hand-over, a card per step, the refusal; Return asks as a final step when the focused or named control is one; the act tool's description says what asks, in both gate states |
| CT-07 | Gate on: `/api/permissions/@muse` from a paired device: GET; Terminal to Allow, the Trash to Ask, Settings to Block, an app to Block; Reset; an Advanced default of Ask; gate off | The group with its defaults and the apps used; each change applies to the next step with a new revision; Block refuses with where to change it; Reset restores; the Advanced default decides unset steps, not apps; a Mac-limited app is read-only ("Set on the computer itself."); without the gate no group |
| CT-08 / CT-08b | Gate on: Settings > Permissions > Manage > Computer on the Mac at 1280 and a paired phone at 390, English light and Chinese dark; then the gate off | Rows, pickers, notes, Saved and Reset as designed, "Steps on the computer"; no sideways scroll; screenshots reviewed; with the gate off, no Computer row and Manage as before |
| CT-09 | Gate on: a step set to Ask | The chat's card says what runs: the whole command when known, else its end; Chinese on a Chinese phone, English on the Mac |
| CT-10 (iPhone app) | The iPhone app on Simulator `ox-1`, recorded, English light and Chinese dark: the agent checks Terminal's tabs, then runs a command; Terminal set to Allow; the next command | No card while switching; one card with the command; none once allowed; frames reviewed |

## Computer steps without cards execution record

Built 2026-12-10 on branch `computer-permissions` from `c64cb1b2`, then rebased onto the other session's 0090 slices C1 and C2 (`6eb08f07`), the Daily note (`961437f8`) and `0e8823dc`; the only conflict was `host.ts`'s config import.
- **Host and page cases:** computer-use 77 of 77 (CT-02–CT-07 among them) and computer-page 35 of 35 (CT-08, CT-08b, CT-09) on `8f577606`, 0093 on `961437f8`.
- **CT-10:** English light 8/8 and Chinese dark 8/8, recorded, frames reviewed (before the rebases; they changed none of the page or the cards).
- **Code review:** seven passes; each finding fixed with a test. **Mutations:** 81 of 81 caught.
- **Regression with the gate off on `8f577606`:** app shell 118 (4 skipped), client refresh 5, overlay kit 5, remote control 11, notifications 5, phone 41, combine 53, proactive 10 and its page 5, Host 21, uploads 6, learned skills 9, services 90, browser jobs 45, web search 13, public lookup 4, implicit public reads 2, discovery read 1, space journey 10, the model suites 71, workspace 384/387 (Phone guide NA-25/27, Provider functions and Folder searches pass alone, 3 of 3), agent 83. Typecheck 21 errors, as at the base.
- **Installed** on the owner's Mac at 04:41 PT as `8f577606` (the same patch as `4119c4a4` on `0e8823dc`), with the gate (66 gates). The live Host serves the Computer group: Steps on the computer with terminal, settings, deleting for good and installing on Ask and the Trash on Allow; apps join as the agent uses them.
- **Not run:** the real model on the real Mac (the owner's check: ask the agent to check the Terminal tabs, then to run something), Safari and the apps' own web views other than the iPhone journey, a physical iPhone.

## Follow-through packet FT (decision 0057)

**Request (2026-12-04, from the owner's review of the Main chat):** "these request should not be happened. also, the agent should be able to actively telling user that it is blocked when later the screen is locked, or it should tell user that it has completed the request, don't wait for the user to ask, it should automatically monitor the job and completed by its own and announce user". In that chat the agent asked twice whether to send a message the user had told it to send, said "I'm watching the terminal" with nothing watching, tried to wait inside a step, and asked to be told once the Mac was unlocked.

**Behind `OPENOX_FOLLOW_THROUGH`** (default off; needs `OPENOX_MUSE_PARITY`):
- **Guidance (`follow_through`):** do what was asked without re-confirming; a step that must wait for something checkable becomes a follow-through; never promise later work without one; steps can't sleep; a locked Mac is not a reason to ask the user to report back; plain words.
- **No card** for a condition check the user asked for in a chat they started: interval up to 1 h, deadline within 24 h, current chat, no services, fewer than 3 pending. Scheduled, Goal, page, discovery and temporary runs keep the explicit card.
- **Quiet checks:** each runs in a temporary chat with the chat's model, removed afterwards; no chat entries, chat-list row, notification or attention notice. A check may observe and open apps but not act, can't create more work, can't ask for approval, and ends quietly if the person uses the Mac. Its approval receipts share one key per follow-through.
- **Final step:** when a check reports the condition met, the step runs in the user's chat as a hidden-prompt turn with the rules of the user's own turn (computer use, browser trust, cards for commit steps); its reply is pushed under the follow-through's name. It can't delete or pause its own follow-through; Ox marks it done.
- **Blocked:** a locked Mac, OpenOx not running, a missing permission or computer use turned off is told once in the chat (a Host-written line, not model context) with a high-urgency notification. Ticks then wait without the model, and a change on the Mac checks at once. A Mac busy with another chat makes the step wait for the next check. Stop at the Mac pauses it and says so.
- **Endings and restarts:** expiry and failures are told in the chat. A restart resumes an interrupted check and pauses an interrupted final step with a message. With the gate off, saved follow-throughs pause.
- **Mac app:** while a follow-through that uses the Mac waits, the bridge holds a display-sleep assertion; the menu shows "Keeping this Mac awake for OpenOx" and "Let this Mac sleep".

## Follow-through execution record

- **FT-01–FT-10** (`computer-use.test.ts`, scripted model and the fixture bridge): 8 cases, all passing; each failed before the change or before its review fix.
  - FT-01/02/10: the card without the gate and outside the bounds; none within them; the guidance.
  - FT-03/04/05/09: a quiet check (only open_app and observe reach the bridge; act and new schedules refused; chat, list and notifications unchanged); met, the step in the chat with no user bubble and one notification named by the follow-through; the Mac kept awake meanwhile, and not for a follow-through that never used it.
  - FT-06: Return in Terminal asks "Run a command" in the chat with an attention notification; the step's attempt to delete its own follow-through is refused.
  - FT-07: locked, told once; no model requests while locked; unlocking carries on at once; a new lock is told again.
  - FT-07b: Stop at the Mac pauses and says so; another chat holding the Mac makes the step wait; gate off pauses a saved one.
  - FT-07c: repeated checks share one approval record, also after the chat is edited; a Stop at the Mac holds only its own step; a busy Mac that frees up mid-step completes once; a look at the screen doesn't clear a missing Accessibility; a step that types without looking is done once; pausing mid-step isn't an interruption.
  - FT-08/08b: the deadline is told; a restart resumes a check but pauses an interrupted final step, also after a Host shutdown mid-step.
- **Code review:** four passes found 14 problems, all fixed with tests: approval-history growth, a shutdown mid-step, a Mac busy with another chat, attention notices for hidden checks, Stop at the Mac, discovery runs, the gate turned off, then record conflicts (also after an edit), a stale stop, sticky retry and blocker flags, `finishing` left set by a pause, and a step that acted without looking being run again.
- **Regression:** computer use, remote control, Computer page and notifications 51/51 on the final code.
- **FT-11** (Chromium, app shell on): the card reads Waiting · until …, Waiting for the Mac to unlock, Done and Stopped waiting; the Host's lines in English (1280) and Chinese (390, dark), with no sideways overflow.
- **FT-12** (the owner's real model, Gemini 3.8 Flash on Vertex, isolated Host with the owner's gates, fixture Terminal, recorded): "Tell the agent … once it's finished" got "…I'll wait for it to finish, send your message, and let you know here" and a follow-through without a card; a quiet check left nothing in the chat; when the agent finished, the message was typed, Run a command approved in the page, and the reply said it was sent. With the Mac locked, the reply said it would carry on once the Mac was back, the chat was told once that it was blocked, and unlocking carried on to the same end. All checks passed.
- **Regression:** computer use, remote control, Computer page and notifications 47/47; the workspace, services and app-shell suites 475/477, with the 2 order-dependent tests passing alone.

## Mac unlock packet MU (decision 0058)

**Request (2026-12-04, 00:50 PT):** "for the first time agent trying to unlock the host screen, should ask user to add the credential (store in the credential storage) or if user would like to manually unlock the screen by themselves."

**Behind `OPENOX_MAC_UNLOCK`** (default off; needs `OPENOX_COMPUTER_USE` and the Mac app):
- **First time locked:**
  - **In a chat the user started,** a card offers **Save my Mac password** or **I'll unlock it myself**.
  - **In a quiet follow-through check,** the "locked" line offers the same two.
  - **The choice is remembered** (`macUnlock: manual`, or a saved password).
- **Saving:**
  - The password goes once to the Mac app, and only from a page on HTTPS or on this computer (Tailscale's HTTPS and an SSH tunnel arrive on this computer too). On any other page the form has no field and says how to answer, and Settings explains instead of asking; the Host refuses it too.
  - After five wrong passwords in a row, the next waits 30 seconds, doubling up to 15 minutes.
  - The Mac app checks it against the account (Open Directory) and keeps it in its Keychain (generic password `com.openox.agent.mac-unlock`, this device only, available after first unlock).
  - The Host never keeps it; it isn't in the model's context, the chat, logs, files or exports.
  - Secure store lists it as "This Mac" with Remove.
- **Unlocking:**
  - With a saved password, the Host asks the Mac app to unlock: wake the display, type the password with the layout's keys, press Return, and wait for the unlock.
  - The lock is checked before every key and before Return. If the Mac unlocks some other way first (Touch ID, a Watch, the person), typing stops at once and the Mac is theirs. Remote control's input is ignored while the password is typed.
  - The chat gets one line, and a notification is sent; a follow-through's chat hears it once.
  - It unlocks only when the lock is all that's in the way (not, say, when Screen Recording isn't allowed), and a step waits for a lock already on its way.
  - If OpenOx unlocked the Mac, it locks it again 2 seconds after the agent's task ends, also between a follow-through's checks. The Mac app presses ⌃⌘ and the key that types Q with ⌘ in the current layout, and reports done only once the Mac is locked; a lock that doesn't happen is tried again.
  - Not if someone used the Mac's own mouse or keys since OpenOx unlocked it: then it's theirs. With a saved password, a waiting follow-through keeps only the Mac on and lets its display sleep, so the person's own auto-lock applies.
  - A paired device taking control of a Mac OpenOx unlocked locks it at once (also while the password is being typed), as the device may not know the password, and nothing unlocks it while a device is in control. The agent pauses as before ("… is in control"), and its next step after Continue unlocks.
  - A step in a chat that finds a quiet follow-through check using the Mac (one resumed as the password was saved, say) waits for it, up to 30 seconds, instead of failing.
  - A password that no longer works is forgotten and the choice asked again. A miss this time (the lock screen was slow, say) keeps it.
- **Settings › Host and connections:** "Unlock this Mac" shows the choice, with Save password or Remove.

## Mac unlock execution record

- **MU-01–MU-08** (`computer-use.test.ts`, scripted model and a fixture lock screen and Keychain on the synthetic bridge): 3 cases, all passing; each failed before the change.
  - **MU-01/02/03:**
    - With the gate off, a locked Mac is only reported.
    - With it on, the first time asks once: "I'll unlock it myself" is remembered; "Save my Mac password" rejects a wrong password and keeps the right one, then unlocks, tells the chat and notifies.
    - The password is in none of the model requests, the view, the logs or the data folder.
    - The Mac is locked again after the task.
  - **MU-04/05/08:**
    - A saved password unlocks with no card and locks again after.
    - One that no longer works is forgotten, said and asked again; a miss keeps it, and the chat hears the Mac is locked.
    - The transport rule: plain HTTP from another address is refused; HTTPS and this computer's own connections are accepted (a paired device over loopback saves it).
  - **MU-06/07:**
    - A quiet check's "locked" line comes first; saving the password carries the follow-through on at once.
    - With a saved password each check unlocks with no locked line and the Mac locks again after it while the follow-through still waits; the chat hears "Unlocked" once.
- **Review round (2026-12-04, MU-11–MU-15):** a code review found six issues; each fix has a case that fails without it (8 mutations, all caught).
  - **MU-11:** Touch ID unlocks as the Mac app types: no "Unlocked" line, no lock after.
  - **MU-12:** a paired device takes control while the agent works; the Mac still locks once the work is done. (Second round: it locks at once on takeover, see below.)
  - **MU-13:** a lock refused because someone used the Mac is left alone; one that didn't lock is tried again at the next task's end.
  - **MU-14:** after five wrong passwords (four in Settings, one in the chat's form) the next is refused unchecked with "Try again in 1 min.", and the chat says why.
  - **MU-15** (Chromium, a plain-HTTP page at another address, 390): the chat's password form has no field or Save, says how to answer, and Cancel works; Settings' Save password explains instead of asking.
- **Second review round (MU-12 revised, MU-16, MU-17):** five more issues, each fixed with a case that fails without it (5 mutations, all caught).
  - **MU-12 (revised):** taking control locks the Mac at once; another chat's step doesn't unlock it while the device is in control; after Continue, the next step unlocks, and the Mac locks again once the work is done.
  - **MU-16:** a step that starts while the relock is on its way waits for it and unlocks again, instead of failing mid-step (the fixture refuses commands once locked, as the Mac app does).
  - **MU-17:** without Screen Recording, the Mac isn't unlocked, as that wouldn't help.
  - **MU-06/07:** the Mac app is told to let the display sleep only while a password is saved.
  - **Layouts:** the ⌘-table lookup gives key 12 on US and "Dvorak – QWERTY ⌘" (7 without ⌘), 7 on Dvorak and 0 on French AZERTY (a one-off check against this Mac's layouts).
- **Third review round (MU-18–MU-20):** two more issues, plus a race the UI test exposed; each case fails without its fix (3 mutations, all caught).
  - **MU-18:** a device takes control while the Mac app types the password: locked again at once, no "Unlocked" line, and the step pauses for it.
  - **MU-19:** while a chat waits on the first-time card, another chat's work with a password saved in Settings still locks the Mac again.
  - **MU-20:** a chat's step waits for a slow quiet check that has the Mac, then goes on.
- **MU-09** (Chromium, app shell on), with screenshots: the line's two choices in Chinese at 390 (dark), and in English at 1280:
  - the card;
  - the password form, with a password-type field and the wrong-password message;
  - the "Unlocked" line;
  - the Settings row;
  - Secure store's "This Mac" row, whose Remove works (from any page: removing sends nothing secret).
- **MU-10, the owner's own check:** waits for the owner. With the Mac locked, ask from the phone, save the password, and the Mac should unlock, run the step and lock again.

## Unlocking from a device, Mac unlock second round (decision 0059)

**Report (2026-12-04, 09:22 PT, after the owner tried 0058 from the iPhone with the Mac locked):** "When the screen is locked, the screen sharing is showing black fully and I can't see the lock screen and don't know if I can type password directly under control. Once I said I will unlock myself, there is nothing happened, the agent should send me a card to control the screen. And once I changed my mind to want the agent store the password and do it for me, it is not working".

**What happened (Main chat and Host log, 09:14–09:19 PT):**
- **Black screen:** the Host stops capture while the Mac is locked, and full-screen control had no locked state.
- **"I'll unlock it myself" (09:15:36):** the step failed with "Tell the user to unlock the Mac, then ask again", and the remembered choice hid the card from then on.
- **"I will give you the password":** the assistant had no tool to offer the password form again, so it refused twice and said macOS blocks automated input at the lock screen.

**Behind `OPENOX_MAC_UNLOCK`:**
- **The unlock card:** a step that needs the locked Mac without a saved password shows "Unlock <Mac>" (a page card, `page: "unlock"`, done "Unlocked").
  - **Unlock from here:** a password dialog, sent to `POST /api/computer/unlock`.
  - **Save my Mac password:** 0058's dialog. Once saved, the Host unlocks with it once and the chat hears "Unlocked …".
  - **Stop:** the step ends with "… is still locked: the user stopped unlocking it".
  - **The step waits;** however the Mac is unlocked (from here, at the Mac, Touch ID), the Host answers the card "Unlocked" and the step goes on.
  - **Replaces 0058's first-time choice:** the remembered "I'll unlock it myself" no longer hides the card.
  - **A saved password that misses this time:** the card follows, with a note. One that no longer works is forgotten first, and the card offers saving again.
- **`POST /api/computer/unlock` (`{ password }`):**
  - **Who:** only over HTTPS or this computer's own connections, and only while remote control or computer use is on (409 otherwise). It's routed with computer use alone.
  - **Limit:** it shares 0058's limit on wrong passwords (after five in a row, 429 with the wait).
  - **Typing:** the Mac app's new `unlock_with` checks the password against the account first (a wrong one is never typed), types it once with 0058's guards and keeps nothing.
  - **It's the person's unlock:** no relock after, no lock when they take control, and no "Unlocked" line.
- **`ox.computer.unlock`:** for when the user asks the assistant to unlock the Mac or offers the password. Already unlocked says so; with a saved password it unlocks with no card and the Mac stays unlocked; otherwise the card waits. Its description tells the model never to ask for or use a password in the chat.
- **The lock panel,** on the Computer page and in full-screen control, instead of black:
  - a lock, "<Mac> is locked", and that macOS doesn't share the lock screen;
  - a password field with Unlock;
  - keys, taps and wheel events in the panel never reach the stage, and the view sends nothing while the Mac is locked;
  - on a page that isn't secure it explains how to open OpenOx securely instead;
  - the status line above it is hidden while it shows.
- **The follow-through's locked line:** without a saved password it always offers Unlock from here and Save my Mac password.
- **Settings › Host and connections:** "Unlock this Mac" says either that the saved password is used, or that OpenOx asks.
- **The chat:** a list showing its newest message keeps showing it when a redraw adds to it. The locked line's buttons had arrived after the first scroll and sat under the floating message box (in 0058's screenshot too).

**Execution:**
- **Host cases** (`computer-use.test.ts`, scripted model, the fixture lock screen and Keychain on the synthetic bridge), all passing:
  - **MU-01/21/22/23/25/26:** gate off unchanged (no route); the card; a wrong password from here refused with nothing typed; the right one typed once; the step goes on; the password is nowhere else; no relock; unlocking at the Mac closes the card; Stop; the remembered choice no longer hides it.
  - **MU-04/05/08:** a miss keeps the password and shows the card with its note; a password that no longer works is forgotten and the card offers saving again.
  - **MU-19/20/24:** two chats' cards close on one unlock from here; a password saved while the card waits unlocks once, closes it, tells the chat and locks again after.
  - **MU-14/28:** five wrong passwords from here or Settings, then 429 for both; 409 with remote control and computer use off.
  - **MU-27:** `ox.computer.unlock` joins the tools only with the gate; already unlocked; saved (no card, no relock); not saved (the card).
  - **Unchanged:** MU-06/07, MU-11/12/13/18 and MU-16/17 pass.
- **Browser** (Chromium, screenshots reviewed):
  - **MU-09/15/30:** the card and its dialogs at 1280 in English and 390 in Chinese dark; the locked line, whose buttons sit above the message box; Settings and Passwords; a plain-HTTP page explains instead of asking, and Stop still works.
  - **MU-29** (`remote-control.test.ts`):
    - the Computer page at 390 and 1280 (Chinese dark);
    - full-screen control, where typing in the panel sends no input;
    - a wrong password is said there, and the right one unlocks it and the screen streams;
    - the plain-HTTP note.
- **Code review** (two passes) found six issues, each fixed with a case that fails without its fix (6 mutations caught):
  - **A Mac app that disconnected looked unlocked:** its state resets to unlocked, so the card closed as "Unlocked". The wait now needs a connected Mac reporting itself unlocked, and Stop while the app is away ends the step as stopped (MU-19/20/24).
  - **`ox.computer.unlock` and an already unlocked Mac:** when OpenOx had unlocked it for a step, it was still locked again after; it now stays the user's (MU-27).
  - **A misleading line:** saving the password from the card the user asked for posted "It locks again when I'm done" although it wouldn't (MU-27).
  - **Held keys while locked:** dropping all input on a locked Mac also dropped releases, so ⌘ could stay held after unlocking. Releases go through, the keys panel lets go as the Mac locks, and the Host releases devices' held keys (MU-29).
  - **Two passwords at once:** the saved password and a device's could be typed together. One queue now types them one at a time, whichever starts first (new MU-32).
  - **A quiet check calling `ox.computer.unlock`:** that left the Mac unlocked with no relock or notice. It's refused (MU-06/07).
- **Regression on `0c973afe`:**
  - app shell 26 pass, with three capture-only runs skipped;
  - computer use, remote control, the Computer page, notifications, the Host, media and uploads: 96/96;
  - the workspace suite 366/368, and the two order-dependent tests pass alone;
  - the typecheck, and a Mac Debug build.
- **Owner's Mac:** `51284c8e` installed at 18:37 UTC on 12-04, after an idle check (the last activity was an automatic Feed run at 17:28 UTC, and the Mac had been idle 11 minutes).
  - It's a clean, team-signed Release build, since the Mac app changed.
  - 46 gates and 68 conversations are kept, the bridge reconnected, and the tailnet pairing page responds.
  - The Host reports the lock panel; no Mac password is saved.
- **Not run:** MU-31, the owner's real lock screen.

## Open apps pick up a Host update, Mac unlock third round (decision 0060)

**Report (2026-12-04, 11:19 PT, after 0059 was installed):** "unlock the mac from the phone should be happened in the phone openox, right? I still can't see anything in the phone when the screen is lock, you will need to do the e2e test".

**What happened:**
- **The phone kept the old page.** The Host served the new pages (its bundle had the lock panel), but the iPhone app's web view kept the page it had loaded before the Host restarted. Nothing reloaded it: the event stream just reconnects, and the app reloads only when its web content process ends.
- **An iPhone journey found three more problems.** It used the real app on the Simulator, an isolated Host with the owner's gates, a scripted model and a stand-in Mac bridge:
  - **AS-37:** in a long chat, a new card at the end sat under the floating message box (`scrollIntoView` doesn't know about the box).
  - **MU-33:** after the Mac locked again, the last screen image showed through the panel.
  - **Field under the tab bar:** on a Computer page that opened on a locked Mac, the panel's password field sat under the tab bar.

**Behind `OPENOX_CLIENT_REFRESH`:**
- **The Host names its web build:** a hash of the built `index.html`, which names the hashed scripts and styles.
  - It writes the name into the page (`<meta name="openox-web">`).
  - It sends the name in an `x-openox-web` header on every `/api/*` answer, including `/api/health`.
- **An open page that sees a different name reloads once,** to the same place, when it's safe:
  - not while anything is in progress: the shown chat's text, files or quote, other typed text, an upload, an open picker, a recording, a message being sent, an edit, an open temporary chat, a dialog, the phone's keyboard or full-screen control;
  - other chats' unsent drafts, files and quotes go over the reload in the tab's session storage, for the same profile and content, instead of holding it;
  - it tries again every 15 s, and reloads once per build (session storage);
  - when the app comes back to the foreground, it asks `/api/health`.

**With the app shell and the 0059 unlock panel:**
- A new card at the end of the chat scrolls to above the floating message box.
- When the lock panel appears, the screen images are cleared and the view lets go of held keys; frames that arrive while locked are dropped.
- A wrong password clears the panel's field.
- A Computer page that opens on a locked Mac brings the panel's password field into view, once. App-shell pages keep a focused field above the tab bar (`scroll-padding-bottom`).

**Execution:**
- **CR-01/02** (`client-refresh.test.ts`, Chromium):
  - without the gate, neither the page nor the API answers name a build; with it, both name the same one;
  - a page told of a newer build reloads at once when nothing is in progress, to the same place and only once;
  - with a draft, it waits until the draft is gone.
- **CR-04–06** (`client-refresh.test.ts`, Chromium, after the code review):
  - an open temporary chat, the iPhone app's open picker, an upload and an unsent attachment each hold the reload;
  - leaving the temporary chat (even with words left in it), or removing the attachment, lets it happen;
  - a password typed on the lock panel holds it when the page learns of the update through its own calls; emptied, the page reloads;
  - another chat's draft and file don't hold it, and are still there after it.
- **AS-37** (in the Mac unlock UI case, `computer-use.test.ts`): the card arrives at the end of a long chat in Chinese at 390, and its buttons sit above the message box.
- **MU-33 and the opening view** (in MU-29, `remote-control.test.ts`):
  - no screen image is left behind the panel after the Mac locks again;
  - at 390×680, the field and Unlock are above the tab bar when the page opens.
- **Mutations:** each case fails without its fix (5 caught).
- **Code review** found problems in the reload over three passes, all fixed with cases that fail without the fix (8 more mutations caught); none in the opening scroll:
  - **It would have deleted an open temporary chat.** Leaving the page deletes a temporary chat, and a reload leaves the page. An open temporary chat now holds the reload (CR-04).
  - **It missed work in progress.** These now hold it too (CR-04, CR-05):
    - uploads, and the iPhone app's picker while it's open;
    - a recording or its transcription;
    - modal screens built without `<dialog>`, such as the live page viewer;
    - the phone's keyboard being up;
    - text typed in any field, such as the lock panel's password.
  - Search boxes aren't counted, since a leftover search would hold every update.
  - **Other chats' unsent work could hold updates for the rest of the session.** A discarded temporary chat's leftover draft, or a failed reply send, can't be cleared from the screen. Other chats' drafts, files and quotes no longer hold the reload; the page keeps them in the tab's session storage over it, and the new page restores them (CR-06). Only the shown chat's own work holds it.
  - **A message that may already be sent could come back and be sent twice.** Its "may already be sent" record doesn't survive a reload. A chat with an unconfirmed send, or a reply still sending or unknown, carries nothing; it comes back empty, as after any reload (CR-06).
- **iPhone journey, 19/19,** run again on the final code, with screenshots and a recording reviewed:
  - English and Chinese: the Computer page and full-screen control on a locked Mac show the panel, not black;
  - a wrong password is refused and cleared; the right one unlocks and the screen streams; the Mac locking again brings the panel back with no old image;
  - the chat card arrives above the message box; Unlock from here unlocks and the step goes on; Stop ends it;
  - CR-03: the open app reloads into the new build right after the Host restarts with a changed page.
- **Regression on `ce409437`:**
  - app shell, client refresh, computer use, remote control, the Computer page, uploads, notifications, the Host and media: 127 pass, with three capture-only runs skipped;
  - the workspace suite 366/368, and the two order-dependent tests pass alone;
  - the typecheck.
- **Owner's Mac:** `ce409437` installed at 21:15 UTC on 12-04, after an idle check (the last activity was an automatic Feed run at 19:40 UTC, and no chat or remote session was running).
  - It's a clean, team-signed Release build, since the Mac app bundles the Host.
  - `OPENOX_CLIENT_REFRESH` was added (47 gates). The page and API answers name build `f4b532a813b54ed4`.
  - 69 conversations are kept, the bridge reconnected, and the tailnet pairing page responds.
  - The iPhone app has to be closed and reopened once to load the page that reloads itself.
- **Not run:** MU-31, the owner's real lock screen.
- **Seen, not changed:**
  - In the app shell, a toast takes space under the tab bar and pushes the message box and tab bar up while it shows (as in round 5's "Copied."). It is left for an app-shell round.
  - Coming back to the app redraws the Computer page, which empties a half-typed lock panel password. This happened before 0060.

## Computer page packet CP (decision 0054)

`OPENOX_COMPUTER_PAGE` (default off): one Computer page (电脑) takes the Desktop entry's place and, in the Mac app, the Host Console window's.
- **Page:** the Host's status and the address phones use, screen sharing, "Let OpenOx use this Mac" and the devices with access, the same on every device.
- **Gates:** the Computer entry follows `OPENOX_COMPUTER_PAGE`, screen sharing follows `OPENOX_REMOTE_CONTROL`, and the switch follows `OPENOX_COMPUTER_USE`. With the gate off, the Desktop entry, page and console are unchanged.
- **Clients:** browser and the iPhone app (the same web page), and the Mac app's Host menu.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CP-01 | Gate off | Unchanged: the Desktop entry and page, the Host console entries, and the Mac app's Host menu opens the console window |
| CP-02 | Gate on, This Mac at 1280 | "Computer" in the rail and the title; `#/desktop` lands on `#/computer`; status, screen sharing, the switch and Devices with access in that order, in a reading-width column |
| CP-03 | Gate on, a paired phone at 390 (English light, Chinese dark) | From the menu sheet: the same sections, the live screen and display strip, the switch read-only, Devices with access with Pair a device, no horizontal scroll |
| CP-04 | Gate on; Pair a device from the page on This Mac and on a phone | The pairing dialog with the QR code, the code and the phone guide; a newly paired device joins the list; `#/computer/pair` opens the page with the dialog |
| CP-05 | Gate on, two paired devices; Revoke one | Confirmation, then the device leaves the list and its session ends; This Mac has no Revoke; a device revoking itself is signed out |
| CP-06 | Gate on, computer use on, a task running; the page on a phone | "OpenOx is using this Mac for …"; Activity opens the agent panel's Activity |
| CP-07 | Gate on, the Mac app's QA build; Host › Host Console… and Pair a Phone… | The workspace window shows `#/computer` (with the pairing dialog for Pair a Phone…); no separate console window opens |
| CP-08 | Gate on, the iPhone app on `ox-1`; Menu › Computer | The same page inside the app; Pair a device and the screen work |

## Computer page execution record

CP-01–CP-06 (2026-12-03, branch `computer-page` on `personal-agent` `488c430f`; web and Host `278ff7b1`, Mac app `26250591`): `computer-page.test.ts` runs an in-process Host with the scripted model and a synthetic bridge that reports two displays, streams rendered pictures of them and answers computer-use steps; Playwright opens it at 1280 and 390. Before the change 0/5 passed (only the gate-off half of CP-01/02); now 5/5:
- **CP-01:** without the gate the rail's Desktop opens the Desktop page, `#/computer` is no page, the ⋯ menu's Open Host console and the Settings row stay, the phone menu reads Desktop, and the settings carry no `computerPage` feature.
- **CP-02 (This Mac, 1280, English, light):**
  - the rail reads Computer and opens `#/computer`, and `#/desktop` lands there;
  - the header has the Host's name, "Running on this Mac" and the phone address (`qa-mac.tail0000.ts.net`) with Copy, which copies the https address. Without an address it says "Same Wi-Fi only until Tailscale is set up", and How it works shows the `serve --bg <port>` command;
  - screen sharing is the Desktop page's content (Turn off, "No device is connected.", the preview of both displays) without its own title, and there is no Control on This Mac;
  - "Let OpenOx use this Mac" has Turn off;
  - Devices with access lists This Mac (Host) first, marked This device and without Revoke, then each device with its kind, last use and Revoke, and Pair a new device;
  - the sections come in that order, each at most 760 px wide, with no horizontal scroll;
  - the ⋯ menu has no Open Host console, and the Settings row opens the page instead. The agent panel's tab reads "Computer and browsers", and its card opens the page;
  - with `OPENOX_REMOTE_CONTROL` off the page keeps the Computer entry, the switch and the devices, without screen sharing.
- **CP-03 (a paired phone at 390, English light and Chinese dark):** opened from the menu sheet (Computer, 电脑), the page says "Connected to <Host>" (已连接到 …) and shows the address, the live screen with All, 1 and 2 (全部), Control without the keyboard, the switch read-only (On, 已打开), and Devices with access (可以访问的设备) with Pair a new device (配对新设备). Each device row is at most two lines, and nothing scrolls sideways. A paired laptop at 1280 (Chinese, dark): the live screen spans the page while the text column stays at most 760 px.
- **CP-04:** Pair a new device on This Mac's page (1280) and on a phone's (390, Chinese, dark) opens the existing dialog with the QR code (the tailnet link), the code and the phone guide. A tablet paired with that code joins the list. `#/computer/pair` opens the page with the dialog and lands on `#/computer`.
- **CP-05:** Revoke asks first, and Cancel keeps the device. After confirming, the device leaves the list and its open page returns to pairing (its requests get 401). This Mac has no Revoke (the Host answers 409). A phone revoking itself is told it will be signed out, returns to pairing and leaves the Mac's list.
- **CP-06:** while a chat titled "Unlock the vault" waits on a hand-over card, the phone's page says "OpenOx is using this Mac for “Unlock the vault”." (OpenOx 正在为“Unlock the vault”使用这台 Mac。), and Activity opens the agent panel's Activity on Main chat with the computer activity. The card says "or from the Computer page", and its Open Computer opens the page in control mode. After the task the line is gone.

**Also in this change:** with the gate the Host tells the other devices when one is paired or revoked, so their lists stay current (the event used to only close a revoked device's connection), and the page rereads last use every 30 s while visible. Computer-use cards name the Computer page ("电脑"页面).

**Regression checks (one at a time):** remote control 7/7, computer use 21/21, the workspace's `RC-1|NA-|NT-08` subset 7/7 (NA-25/27's Tailscale case failed once in the first run, then passed alone and in the rerun), pairing workspace entry 6/6 and local entry 6/6. The `apps/linux` typecheck has no errors; the repository typecheck shows only the base's 10.

**Screens reviewed (outside the repository):** This Mac at 1280, English, light, with two displays and four devices, also without a phone address; a phone at 390 in English light and Chinese dark; a laptop at 1280 in Chinese dark; the pairing dialog from the page at 1280 and 390; the computer-use line on a phone. Fixed during review:
- a device's last use was cut off on phones ("Last used Just now"); within a minute it now reads "Active now";
- the phone's screen had empty space above and below two displays;
- Control sat at the screen's left edge rather than in the text column.

**Mac app (built, not run):** with `OPENOX_COMPUTER_PAGE=1` in launch.json's environment, Host › Host Console… and Pair a Phone… open `#/computer` and `#/computer/pair` in the main window for This Mac while the app is signed in to that workspace. Otherwise, for example for a Host started outside the app, the console window opens as before. "Sign in to the Host on this Mac"'s Open Host Console and the DEBUG automation `console/<action>` follow the same rule. OpenOxMac (QA bundle ID) and OpenOxiOS build, with only the older deprecation warnings.

**CP-07, the Mac app (2026-12-03, coordinator):** a QA build (own bundle ID, home and data, port 9892) started its own Host with the gate. It was driven through DEBUG automation; the screens are DEBUG snapshots.
- **Host Console…:** opens the workspace window on `#/computer`: Computer, QA Mac, "Running on this Mac", screen sharing, the switch, and Devices with access.
- **Pair a Phone…:** opens the page with the pairing dialog, then sets the address back to `#/computer`.
- No separate Host Console window opens.
- **Found and fixed (`701f9ac3`):** without Tailscale, the long pairing dialog opened scrolled to its code, with the title out of view. With the gate it now opens at "Pair a new device". WebKit scrolls to the focused Done button after layout, so the top is restored on the next frame. CP-04 covers it in Chromium; this run covers WebKit.
- **Result:** 6/6.

**CP-08, the iPhone app (2026-12-03, coordinator):** Simulator `ox-1` against an isolated in-process Host with the gate, remote control on, and a synthetic bridge with two mock displays.
- Paired by address and code, then Menu › Computer shows:
  - "Connected to QA Mac" and the Tailscale hint;
  - screen sharing with All, 1, 2;
  - "Let OpenOx use this Mac: Off. Turn it on at QA Mac."
  - Devices with access: This Mac (Host), then this iPhone with Revoke.
- Pair a new device opens the dialog with a code.
- Chinese dark reads 电脑, 已连接到 QA Mac, 屏幕共享 and 可以访问的设备.
- **Result:** 9/9, recorded on video; the screens are reviewed.
- **Seen:** the iPhone app's own device is listed as "Browser", because the app pairs through the web pairing page. Naming app devices needs the Host to record which client paired.

## UX-B2 Search / Agent state packet (V2 execution contract)

The immutable UI inventory supplies exactly89 declarations (82 `muse.ts`,
7 `search.ts`); B1R groups `B2-ATTENTION` and `B2-SEARCH` add exactly4.
Private `muse-ui-b2-caseplan.json` records every original ID, current caller,
owner, condition and fixture before production UI edits. Source declarations,
executed states and unique viewer-reviewed rasters are separate measures.

| Workflow | Actual boundary and required states |
| --- | --- |
| B2-RAIL | Original four-item More menu, shortcuts/support explanation, keyboard/close/current focus, compact/scroll and real pin-read retry; no external support submission |
| B2-ACTIVITY | Real schedules/watches/notices; loading, empty, warning, read failure/retry, tabs/late results and original detail callers; no standalone Inbox |
| B2-IDENTITY | Original name/avatar/public-image owner; validation/upload, pending, confirmed/verified/unknown save, peer CAS, protected discard/reload and real focus/scroll |
| B2-SOUL | Missing/empty/unreadable original SOUL, readonly/Edit, original hash/CAS, pending/conflict/unknown/read-only verification, nested close/reload; MEMORY stays independent |
| B2-HISTORY | Actual trusted approval/PageCalls decisions, original empty/loading/failure/continuation, safe detail fields/meaning, real chat/page/deleted context, close/nested shortcuts and peer focus |
| B2-SEARCH | Original recents/fulltext/files/exclusions/cursors/epoch; loading/empty/partial/failure/retry, exact anchors/Back/Latest, keyboard/focus/close/reopen/late/context preservation |
| B2-ATTENTION | Original notice UUIDs/readAt/counts and eligible painted chat; snapshot failure, uncertain read, explicit readonly check/retry and no automatic uncertain mutation replay |

Use the existing private paired gym harness and maintained workspace/services/
browser/web protocol runners, not another suite. Genuine defects require actual
rendered RED, immediate main checkpoint, minimal double-gated Linux/web fix and
matching GREEN. Review selected original screenshots at readable CSS scale in
EN System/dark1285x736 DPR2 and ZH/light390/coarse/reduced-motion, with relevant
long-copy/scroll/keyboard variants; text4.5 and nontext3 thresholds are unrounded.
Keep Muse geometry, prior source-specific evidence and all original owners.
Record exact N/A/routing/resource blockers rather than inventing variants.
Final gates are affected protocol/caller/off checks, normal lint/build/types,
LOC/tree/callpath/complexity/performance review and five actual unchanged native
input/output graphs for Linux-only changes. Changed native inputs require both
native target builds; the missing normal iOS configuration is not waived.
Storage/owner/encoding/execution changes require the ordinary predecessor/write/
relaunch matrix. Installed Preview310eb664/PID45320 and user data remain untouched.
Formal V95 and chart acceptance remain0; other finite packets remain open.

The source-traced B2 follow-up freezes private
`muse-ui-b2-page-change-addendum.json` before further UI edits: current Search
opener/continuation/ARIA focus, explicit identity/SOUL progress and empty-file
semantics, notice readonly-check progress/focus, original searched-chat title,
and Search-file source invalidation/explicit same-query recovery. Only these
Linux/web call paths and Muse-scoped tokens/critical touch targets may change.
Original callbacks, refs, CAS, notice eligibility/read receipts and owners stay
authoritative; ordinary/off and native inputs must remain unchanged.

UX-B2 now resolves the exact89+4 source declarations through reviewed original
owner workflows. Private `muse-ui-state-ux-b2-results.json` separates93 covered
source obligations from113 reviewed execution records/109 unique original
rasters; static variants overlap. Source runtime is`6d499b2e`; earlier captures
keep their real revisions and only changed editor-feedback/Host-copy states
were replaced. A genuinely visible below-fold warning supplements its first
capture; withheld opens are excluded. Both original off modes pass.
The maintained owner/dependent31 cases/1,899 assertions, normal lint/build/six
TS projects and five actual unchanged native input/output graphs pass.
No native compilation, old Library waiver, storage-upgrade or whole-product
acceptance is claimed. Original68 routed B1R obligations retain their C/E/F/G/H/I
owners; other packets, first-run UX-E disclaimer, charts and formal V95 remain open.

## Muse file viewers and compatibility Files packet UX-C3

UX-C3 freezes the immutable35 `file-viewer.ts` and five `app.ts#renderFiles`
UX-C rows plus the34 original B1R `C-FILES` routed IDs, a disjoint74-ID set.
The private frozen page-change/V2 plan maps original callers and owner conditions
before UI edits. Review original read/loading/missing/failure/retry, viewer
close/scroll/focus, named Markdown discard and CAS-save failure, Search public
source wrappers, compatibility menus/folders/uploads and conditional off deletion.
Every accepted row needs its exact executed condition and actually delivered
original-scale screenshot; unchanged primitive association is insufficient.
Muse compatibility Files remains failclosed for path deletion; canonical Library
checked deletion is unchanged. No charts, D–I, native compilation, storage-upgrade
or formal V95 acceptance is implied. Unexecuted rows retain exact finite IDs.

Paired RED at `6eb07b6b` reproduces blank viewer/list reads, retained stale
Markdown after an original-owner move, a raw failed-fetch list without retry,
unnamed dirty-file discard, and editable/closable in-flight Markdown saves.
The12-check original-flow packet records seven failures; three corresponding
original-scale images were actually delivered and reviewed. No UI source was
changed before this RED checkpoint; one earlier incomplete driver run used the
wrong expected folder-create status and is not acceptance evidence.

The next bounded20-check viewer RED also renders actual900px scroll painting
Markdown beneath the filename/actions bar. Original nested code, CAS409 and
read-failure states were delivered separately; this scroll failure is preserved
before the Muse-only viewport-inset correction. No chart renderer is involved.

Exact original menu/upload RED now records missing source/parent/overwrite
scope, lost upload-opener focus, enabled in-flight upload controls and continued
selected writes after a committed reply was lost. The original Files read-error
text measures4.06677370182974:1, not4.5:1. These caller-specific failures are
retained before their bounded Muse-only copy/busy/recovery/contrast correction.

Critical Chinese/light390 RED measures original Files header controls40px,
Library navigation39×16px, unnamed compact icon buttons and metadata text
2.9644760775970473:1. Measuring disabled text too exposes held-save status at
1.7144947732909235:1. The menu's earlier42.68px sample was its transient0.97
opening transform, not a persistent target-size defect; settled items are44px.
These are scoped Files/viewer corrections, not a shared palette/menu redesign.

The affected original C2b source/grant dependency caught an introduced
regression: broadcasting Library notifications as global `ox-files` replaced a
managed Space frame before its explicit reload. Actual new-code pixels and the
failed original frame/contentWindow check are retained. The correction must
subscribe only original file viewers to the existing readonly source signal,
not widen Library events to all embedded/managed Space callers.

The final exact-caller edge packet proves real replaced-row focus recovery,
then catches two save-failure dismissal paths losing their disabled Save opener
and a public preview filename at4.313625571897182:1. Fixes stay local to the
original viewer's settled failure focus and Muse file-card name token.

Validated bounded C3 closure accepts66 of the exact74 original IDs, proves one
Files-selection/search state inapplicable from its original/current source,
and retains seven exact IDs: five legacy-off destructive states with genuine
contrast/focus failures, original long save-error scroll, and the complete Files
missing/private/denied matrix. Actual original root/nested empty, normal
read/edit/CAS/download/overwrite/unknown, PageCalls and replaced-node callers
are reviewed; protected MEMORY is never erased to manufacture empty.
The maintained32-case/877-assertion protocol packet, normal lint/build/six TS
projects and five actual accepted782c/c176 native graphs pass. Native compilation,
storage upgrade reruns, charts and V95 are not claimed. Full source, actual
accepted/rejected/historical image accounting and finite IDs belong to private
`muse-ui-state-ux-c3-results.json` and `muse-ui-file-viewers-handoff.json`.

UX-C3R plans only the seven remaining original IDs in three workflows before
further source edits: the five `app.fileMenu` legacy-off Delete obligations,
the original `file-save-failed` long-body/scroll state, and the original Files
missing/private/denied matrix. Reuse the exact off-caller contrast/focus RED
only after unchanged-source comparison. Scope its correction to that caller's
dialog colors and real opener/surviving-control focus, preserving path deletion
and authorization. Muse never dispatches that legacy DELETE. Exercise the
original save route with a transparent owned filesystem fault, real long owner
error, nonzero modal scroll, keyboard return and retained draft. Exercise the
original list owner with new-owned-profile synthetic excluded markers, missing
paths, actual denied filesystem access and transport failure, never fake empty
responses or real private data. Any presentation correction remains double-gated.
Record exact runtime/source/hash/viewer evidence separately; retain C3's66 pass,
one source N/A and all prior atomic/native/storage provenance unchanged.

The C3R original list404 RED renders generic transport-failure copy for a genuinely
absent folder. Its actual original-scale image was delivered before correction.
An initial fixture wrongly treated public `files/state` and `files/vm` namespaces
as private; that diagnostic is not a product privacy failure. Corrected access
fixtures use reserved `payloads/staging/repositories` and a synthetic marker
outside the public tree in the new Profile's own state directory.
The original save-failure caller already handles a genuine849-character disk
EACCES body: at Chinese/light390×520 its actual modal scroll reaches147px and
retains draft/Save focus with one rejected write; no save UI fix is presumed.

C3R's actual ordinary/personal-only Delete now passes the exact original
confirmation, cancel/Escape/backdrop, owner/hash/peer, single-call and return-focus
conditions; its optional ask opener/ID leaves every other caller unchanged.
Normal lint/build/six types,32 maintained protocol cases/877 assertions and five
actual native graphs pass. The compact original Files error recovery controls
still measure62×36px; this rendered RED precedes their scoped44px coarse fix.
Unrelated old off Upload/metadata contrast probes are diagnostics, not accepted
screenshots or permission to change the off palette.

The scoped Muse Files recovery actions now measure at least44px, with the
complete original missing/private/denied/empty/failed and Library-navigation
matrix GREEN. Actual original legacy row focus returned correctly in the DOM
but remained visually unmarked after native modal dismissal; a new22-check RED
records that exact missing outline. Its correction is limited to this legacy
Delete opener, not a global off palette or menu-focus change.

Exact C3R closure accepts the seven remaining original IDs in those three
workflows. The original off Delete opener now has a real visible2px outline
after dismissal (actual dark8.06457762680618/light4.61171071798562 nontext ratios);
its cancel/confirm/path-delete ownership and the Muse checked-only boundary
remain unchanged. Real849-character save errors retain the exact draft and
original bytes, with actual147px compact modal scroll. Original list404,
reserved/private exclusion, real EACCES/symlink denial, transport failure,
owner200 empty recovery and readonly Files/Library navigation stay distinct.
The prior66 passes and one source N/A remain preserved, giving73 pass/one N/A
for C3's original74 IDs, not a new whole-product claim. Fresh image deliveries
are accounted separately from case passes; partial/invisible focus proofs and
pre-fix36px recovery controls are not accepted. Normal lint/build/six types,
maintained32-case/877-assertion protocols and five actual unchanged native
input/output graphs pass. No native compile, storage matrix rerun, charts or
V95 is claimed. New private authorities are `muse-ui-state-ux-c3r-results.json`
and `muse-ui-file-finish-handoff.json`; original C3/atomic evidence is immutable.

## Muse workbench state packet UX-C1

The immutable inventory contains **104**, not108, exact C1 obligations:
Discovery51 + Goals46 + `app.renderWorkbench`4 + routed C-CONTEXT3.
It contains five `renderFiles` records, not one. Those stay in C3; do not
relabel four Files records as workbench passes. The disjoint C partition is
**C1 104 / C2 176 / C3 74 =354**. C2 retains eight historical foundation passes.

Before production changes, private `muse-ui-c1-caseplan.json` records every
literal ID, original owner/caller/condition and targeted V2 workflow. The
refresh and visually discovered reload-title addenda precede their fixes.

| Workflow | Actual boundary and required outcome |
| --- | --- |
| C1-GOALS | Original Goal/Todo IDs, creation key and revision CAS; visible pending/validation/confirmed/unknown, protected drafts and explicit readonly reload; named noncascading deletion, missing versus zero links, manual completion, peer/scroll/menu/focus/route/epoch lifetime |
| C1-DISCOVERY | Original prompt CAS, generation UUID/Side/submission/publish receipt; no-model, noUpdate/incomplete/failed/stopped/unknown/unavailable remain distinct; explicit new-intent confirmation, no late navigation or uncertain replay; actual publication, source/image identity, Love/hide/restore and exact cursor freshness |
| C1-CONTEXT | Original Library/Space/Goal/Feed/Ideas workbench and local conversation; real approved file/Space creation and explicitly sent discussion, retained live frame, Main/Side/context drafts/files and return/reload; original upload/send guards and missing/invalid-source recovery |
| C1-VARIANTS | Real EN System/dark1285×736 DPR2, ZH/light390/coarse/reduced motion, critical light/dark native Chromium pixels, keyboard/current focus, long copy/nonzero scroll and44px touch; both original off modes |

Bounded result: **101 pass +3 source-proved N/A**. Only the auto-generated
long-scroll variants of the three bounded static-label menus are N/A; their
actual open/keyboard/compact/current-caller states were exercised and viewed.
This is not acceptance of C2 editors or C3 Files by shared primitive association.

Runtime `9048bbe7` finishes actual screenshot-discovered Goal/Feed prompt
reload titles naming a saved task. Two historical failed records remain failed;
four corrected EN/ZH originals were actually viewed. The comprehensive
source-labelled `6ab741e2` campaign passes78 workflows/1,032 checks/148 owned
loopback model calls; the exact title-only correction adds four workflows/
54 checks/zero calls. Other applicable captures keep their original source labels.
The viewer separates135 reviewed executions,133 accepted executions and127 unique
reviewed original rasters (125 accepted); none is a unique semantic-state count.
Two inadequate creation crops were explicitly rejected and supplemented by
actual full original context images. Source PNGs remain; lossless true-color
delivery was pixel-verified before review, never used to bypass withheld images.

The existing27 maintained workspace/services/browser/web cases/1,209 assertions,
normal lint/build, six TS projects and five actual unchanged native input/output
graphs pass at the runtime. No native compilation, old Library waiver or storage
matrix rerun is claimed: persisted owners/schema/encoding/authority are unchanged.
Private `muse-ui-state-ux-c1-results.json` and `muse-ui-workbenches-handoff.json`
contain exact IDs, per-condition evidence/source applicability, immutable packages
and301 owned-run cleanup records. C1 removed235 unselected rasters and exact owned
caches while retaining selected RED/GREEN/reviewed images and all previous evidence.
Raw server-internal preparing is not separately screenshot-accepted; actual local
unacknowledged dispatch is distinct. C2/C3/D/E/F/G/H/I, the unaccepted UX-E first-run
disclaimer and unfinished features remain. Formal V95/chart acceptance stay0.
Installed Preview310eb664/PID45320 and its data/configuration were not touched.

## Public website journeys J01/J02 (PX-02–04)

Settings → Permissions → Browser/Websites: offer a separately selectable “Visit and read public pages” rule for navigation and anonymous public GETs. An old Visit-only Allow does not authorize reading. Keep signed-in DOM, page interaction, credentials and file transfer separate. Preserve explicit narrower Ask/Deny, redirects, revocation, per-task expiry and the ordinary/off path.

Chat: the same-site two-page request with the newly selected Allow has no routine read interruptions. An explicit public TXT request uses a typed anonymous download, not a generic Browser script. Check download permission before dispatch, retain original bytes under a new conversation-owned filename, and show a real keyboard-accessible file card. Denial, non-text and HTTP failure do not produce an artifact. No Feed, Goal or Memory writes.

Run original Host protocol cases against owned fixtures first, then the same public paired prompts with real inference, verifying rendered EN desktop/compact file cards, settings, approval count, actual file bytes and reload. Compare only verified Muse reference geometry/assets; don't score unobserved states.

J02 / inline TXT preview: a long URL was cut off at the right edge of the non-scrollable chat thumbnail. Keep the existing type size, paper aspect ratio, bounded preview, filename and one keyboard action. Let long lines wrap inside the paper without changing the saved text, download, or full viewer. On 1280px and 390px layouts, reload an approved mixed-line-ending file with a long unbroken URL segment, measure horizontal text overflow and check the last short line remains visible. Open it with Enter and compare the original content.

PX-02 / named stock and sources: `linux-host-stock-sources.test.ts` checks a foreground ticker lookup, a model-free answer naming the engines that returned results and the pages actually read, and an adjacent request for Yahoo Finance. Only a ticker supported by a public page in this chat may carry over; a new chat, branch, attachment or intervening private request supplies no ticker. Verify the anonymous quote-page GET, no unrelated redirect, challenge/denial reporting and no new site grant. The fixture is not a live market-price check.

## Changes made without the Host packet OE (decision 0105, step 3; gate `OPENOX_OFFLINE_EDITS`, default off, needs `OPENOX_OFFLINE_COPY`)

While the Host can't be reached, a device keeps a change to a to-do or a goal as an operation in its copy's outbox (sealed with the copy's key) and shows it at once, marked "Waiting to sync"; once the Host is back the changes go in order to `POST /api/changes/apply`, each applied once: whole on the revision it was made on, else per field where the device's time on the Host's clock is the latest. Times and answers live in the Host's own `ox.todos.edits` and `ox.goals.edits`, never in the items. 3b: memory saved in its sheet waits too (`memory.text`, the text the sheet started from and the new text; another edit starts from what waits), offered by the Host's settings (`features.offlineMemory`); the Host compares text: memory still as the device started from takes the device's text, otherwise the Host's stays and each line the device added or changed becomes an ordinary suggestion in Review naming the device (`kept`), or, when Review can't take them all, the device's whole text becomes a file on the Files page; its answers in `ox.memory.offline`. While a memory change waits, memory saved or cleared from what shows goes through the outbox too, the Host there or not. 3c: a waiting card answered in a chat waits too (`card.answer`: the chat, the card's id, and an option, a form's values or Cancel), offered by the Host's settings (`features.offlineCards`), but only a card the Host says a device may answer (an allow-list, `answerableOffline`, decided as the card is asked and again when its answer arrives, from the function whose step asked it, its kind and the action it approves): the agent's own questions (`ox.user.choose`) and approvals of the actions listed in `offlineApprovals` (each with its reason; none changes keys, secrets, sign-ins or saved logins, permissions or rules, connections or connectors, browser extensions or profiles, devices or the Host's settings, starts work that runs on its own, or deletes), never one whose approval writes a permission (`grants`). The chat's view marks such a waiting card `offline` (an approval, with the options its listed action lets a device give: never Always approve or a hand-off's, and for a schedule's create not Approve for this task, which would let the task's later create carrying its run's consent skip its card); those answers then wait, showing answered at once, marked "Your answer goes when your Mac is back"; every other card (hand-offs, secrets and the Mac password, a Host function's own questions, keys and sign-ins, any card added later) and Always approve or a hand-off's answer wait for the Host as before. The Host gives the answer as the chat's respond route does while the chat still waits on that card, and otherwise gives nothing and answers `ended`, with the answer the chat recorded if it had one, which the card says once ("This was already answered: …" / "This had ended."); each step keeps the ids of the cards it asks (`cards`) and, with the gate, the action each approves, its answers in `ox.cards.offline`. 3d: a side chat renamed, pinned or unpinned, or archived from its menu waits too (`chat.update`: the chat's id as its item, no revision, and the fields set), offered by the Host's settings (`features.offlineChats`), shown at once in Side chats (the new title, a pinned chat first, an archived one gone; a second line "Waiting to sync") and in the chat's header; unarchiving, Main chat's archive, a temporary chat and a chat's model wait for the Host (sent all the same, the Host refuses them). The Host sets each field only where the device's time is later than a person's last change to it (the chat menus' own changes are dated; the title the Host takes from the first message isn't), through the chat menus' own methods (archiving moves the chat's recurring tasks to Main chat), `merged` where a field kept a later change, `gone` for a chat that isn't there any more (deleted, or replaced by a message edited and run again, which isn't followed: "“…” isn't on your Mac any more, so your change to it didn't go.", once); times and answers in `ox.chats.edits`. The chat list and the open chat are drawn again over the reads they came from as what waits changes, with no new read (after Clear while away, a card answered there waits again and the old title is back at once; a card's answer and a chat's change wait only while the copy holds what they're checked against, so after Clear nothing done to the chat waits until it's read again: its card waits for the Mac, and its menu's changes say the Mac can't be reached); what the Host answered about a change (the chat as it then had it, a chat gone, a card given) is drawn over reads made before the answer until the Host answers a newer read of that list or chat (page-only, at most 100, none after a wipe or with the gate off), so nothing goes back as a change leaves and a later change on the Host is never covered. 3e: a to-do, a goal or a side chat deleted waits too (`todo.delete` and `goal.delete` on the revision this device shows; `chat.delete` with the chat as this device last saw it: its last activity, title, pin, archive and recall), offered by the Host's settings (`features.offlineDeletes`): it goes from what shows at once and the pill counts it; its own changes waiting go with it (a chat's card answers too), and one added here and deleted before the Host is back goes with nothing sent, unless its add may have reached the Host (marked `sent` before it first goes, its answer lost): then the add stays and the delete follows it, to the item the Host made. Main chat, a temporary or archived chat, a chat the kept chat list doesn't show and one with messages waiting to be sent from here wait for the Host as before; while a side chat's delete can wait, its question says "It goes from here now, and from your Mac when it's back, with its messages and files. If it changed there meanwhile, you'll be asked first." The Host deletes it as its route does only if nothing changed since the device saw it (a to-do or goal still at that revision; a chat with no newer message, no request working in it, and its title, pin, archive and recall as seen, compared by value, not by 3d's times); otherwise it deletes nothing and answers `asks` with the item as it now is (no receipt), but a chat archived since is refused, with the chat, as Side chats can't show it ("“…” was archived on your Mac, so it wasn't deleted. It's in Archived chats.", once), and the item comes back as the Host has it with "Changed on your Mac since. Delete it anyway?", Delete and Keep, counted apart on the pill while the Host is away ("1 change needs your answer"). Delete sends the change again naming what the question showed (`confirmed`: the revision, or the chat as the Host had it), deleted unless it changed again (then the Host asks again); Keep drops it; changing the item while asked counts as Keep, deleting it again as Delete, the Host there or not. A delete the Host finds gone was made elsewhere and says nothing; its answers are kept as 3a's and 3d's are, in their existing shape. What the Host answered about a to-do or goal (the item as it then had it, or gone) is drawn over reads of its list made before the answer as 3d's chats are (page-only, at most 100, each dropped once the Host answers a newer read of that list, none after a wipe or with the gate off), so a delete made right after one of this device's own changes is made on the revision that change made. The plan is the business repo's `plans/personal-agent/offline-edits-plan.md`.

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| OE-H1 | Gate off: the apply route, settings, the Host's own to-do and goal routes | 404; no `offlineEdits` feature; no edits record made |
| OE-H2 | Gate on: create, rename, tick and reschedule through the Host's routes; an item from before the gate | Each field dated as it changes (every field on create); the same value saved again isn't; the items and answers carry nothing new; an item from before counts its `updatedAt` |
| OE-H3 / OE-H7 | A create, then the same change again; an update sent again after a restart and after the item moved on | Applied once; the same answer as the first time |
| OE-H4 / OE-H5 | An update on the item's revision; once it moved on, older and newer changes to the same and to different fields; a due time with its zone | Applied whole (`applied`); else each field only where the device's time is later (`merged`); a due time, zone and planned date count as one field; a device's time after the Host's now is clamped |
| OE-H6 | A deleted item; a field or kind that waits for the Host; a value the Host refuses; `__proto__` and `constructor` as an item or a kind | `gone`; `refused` with a reason, nothing changed; 400 `invalid_change` for what isn't a change; the goals stay writable |
| OE-H8 | A change sent for another workspace (its content epoch) | Refused before it's read, as any content write |
| OE-H9 | Changes applied; every stored revision of `ox.todos` and `ox.goals` | No times or answers in them; each item validates against its schema as before (a build without this reads them); a deleted item's times go |
| OE-H10 | A reminder going off on the Host before a device's earlier change arrives: a to-do from before the gate, one made on the device, one with times; a goal made on the device | The device's change still wins where it's later; an item made on a device is dated by its time |
| OE-H11 / OE-H12 | The answers kept past 30 days and past 10,000; a Host whose store fails (disk full) | The oldest go; 503 with nothing changed, so the device keeps the change |
| OE-H13 | 3b: `memory.text` with MEMORY.md as the device started from; sent again after the computer removed one of its lines (its answer lost), after other changes, and after a restart; text the Host has already; the computer saving memory just as the change is written | Applied and written once (devices hear of it: settings and review); the same answer again, nothing written or suggested (the removed line not suggested back); applied without a write; decided again on what's there, so the computer's edit stays and the device's line goes to Review |
| OE-H14 | 3b: memory changed on the Host since `base`; the device changed a line, removed two (one the Host removed too), added two (one twice), one the Host has too, one over 1,000 characters; sent again, after a restart | `kept`: the Host's text unchanged; devices hear of the suggestions; four ordinary suggestions (origin manual, explicit) naming the device ("Changed on {device} while away"), validating against the candidate schema; the long one cut at a word with "…"; `removed` 2 (not the one the Host removed); none twice; Accept adds a line as for any other |
| OE-H15 | 3b: the gate off; with it, memory changes that aren't one (not text, missing, over 512 KB in characters or in UTF-8 bytes, another field, naming an item) | Without: no `offlineMemory` feature, 404, no `ox.memory.offline`; with: `offlineMemory` offered; each refused with a reason and memory unchanged |
| OE-H16 | 3b: 201 new lines with Review empty; Review full (200 records); another change in the same minute; Review filling up mid-way (a line made, the next refused) | `kept` with `file`: the device's whole text in "Memory from {device}, MM-DD HH.MM.md" on the Files page, no suggestion, memory as the Host has it, devices hear of the file; sent again, the same answer and nothing written; the same minute: " (2)"; mid-way: the line made stays and the file is written |
| OE-01 / OE-01b | A phone at 390: to-dos ticked, renamed and added while away, across a reload; then back. A to-do deleted on the Host meanwhile; two refusals for one to-do | Shown at once, marked, the pill counting them, the pill covering neither "New task" nor the title; sent in order, each once, the marks gone; what couldn't be made named once in a toast; a gone item takes its other changes |
| OE-02/03 / OE-04 | Two devices change one goal while away (different fields; the same field), coming back in either order; a device's clock 10 minutes fast | Both fields kept; the same field the later change; the time is the Host's clock, not the device's |
| OE-07 | 3b: a phone at 390 edits memory twice while away (from the Memory page), across a reload; then back | Saved at once ("Saved"), shown at once on the Memory page and the agent's MEMORY card, marked "Waiting to sync", the page saying where changes go, the pill counting it and covering neither Edit nor the title; the second edit starts from the first and joins its change (1 waiting); back: sent once, the Host's memory the last saved, nothing in Review, the mark gone |
| OE-06 | 3b: the Mac changes memory while a phone edits it away; later the phone only removes a line while the Mac adds one | The Mac's text stays and shows; the phone's three lines in Review naming the phone (in English, and in Chinese for a Chinese viewer: "在 QA phone 上离线时修改"); "Your Mac's memory changed too, so your edits are in Review." once; accepted, each line joins the Mac's. Only removed: nothing for Review, the line stays, and "…so the lines you removed are still there." once |
| OE-06c | 3b: the phone adds a line, corrects it and adds another while away as the Mac changes memory; with the Host unchanged, saves twice (and once back to where it started); a change on its way when the Host went again (its answer lost), then another save, while the Mac changes memory | The change stays unmarked (not `sent`) until the Host is back; one change goes and Review holds the corrected line and the other, never the first; MEMORY.md written once, as last saved, and a save back to where it started leaves nothing waiting; the change that may have gone is marked (`sent`) and not joined, so the next save follows it (2 waiting); both kept, each with its own line, said once |
| OE-06b | 3b: Review full; a memory edit and a to-do's tick waiting while the Mac changes memory; then an answer in parts | "Review was full, so your memory edits are saved as a file: “Memory from QA phone, …md”." once, Open shows the file; the file holds the phone's text; the Mac's memory stays; the to-do's tick applied; in parts, "…saved as 2 files, starting with “…”." |
| OE-H16b | 3b: Review full; about 300 KB of memory changed on both; one line of 250 KB (two- and three-byte characters) | The device's text in parts a Profile text file takes (200 KB): "… (part 2).md", split at lines (the long line at a character), together the whole text; `kept` with `file` (the first) and `parts`; sent again, nothing written |
| OE-06d | 3b: a memory change's answer held with the Host there; memory saved again, then cleared, from what shows | The save follows the change on its way and the clear joins the save, in the outbox (no PUT of a revision the Host never gave, no 409); once answered, both go in order and memory ends cleared |
| OE-H17 | 3c: a request waiting on an approval of a listed action (a schedule); the agent's own question (`ox.user.choose`); the approval's change sent again (its answer lost) | Each given once, as through the respond route: the request goes on (its schedule made, its reply written), its card keeping its id (`cards`); answered `applied` again, nothing more made; devices hear of it |
| OE-H18 | 3c: the card answered Deny at the Mac (and sent again; and from another device after a restart); answered at the Mac while its step goes on; answered at the Mac and the request now waiting on its next card; an unlisted card (a provider's delete) answered at the Mac, before and after a restart; the request stopped; the Host restarted; a card or chat that isn't there | `ended` with "Deny" (from the chat's record after the restart, at once while the step goes on), `ended` without an answer otherwise; the unlisted card refused both times (decided again from the chat's record); nothing given (the next card waits as it was); the same answer again |
| OE-H19 | 3c: the gate off (a one-time check in its chat); the view's mark; Always approve, I'll do it myself, I'll do it, Let OpenOx try, an answer not offered, values or Cancel for an approval, no answer or two at once, a change missing its chat or card or naming an item; a form a Host function asks with nothing secret, one asking for a secret, one for the Mac password, a hand-off page, waiting and once no longer waiting; a secret's delete (its approval, then its own "Delete secret?" choice), a model provider's delete, a browser extension's install and a sign-in with a saved login (as their functions ask them); a schedule's delete and a paused schedule's run now (not on the list); Approve for this task on a schedule's create, then the task's later create carrying its run's consent; a goal's daily follow-through and a one-time check in its chat (approvals that write a permission) | Without: no `offlineCards` feature, 404, nothing new kept with steps or shown (no `cards`, `grants` or `offline`), no `ox.cards.offline`; with: only the listed card is marked `offline` (Approve and Deny for a schedule's create); each other refused with a reason and nothing given (the card still waits, then answered at the Mac): the secret still there, the provider kept, the schedule kept and still paused; Approve for this task refused and Approve taken, the later create still asking, nothing granted; no permission written |
| OE-H20 | 3d: a chat with a daily task; `chat.update` setting its title, pin, archive and recall; sent again after the Mac renamed it (its answer lost) | Applied through the chat menus' own methods: the title, the pin, archived (its daily task now in Main chat), left out of recent chats; devices hear of it; each field dated with the device's time in `ox.chats.edits` and in no chat document; the same answer again, the Mac's title kept |
| OE-H21 | 3d: a rename at the Mac after the device's time with the device's pin; two devices' renames, the later coming first and then last; a chat renamed on a device before its first message reached the Host | `merged`: the Mac's title kept, the pin set (a field nobody changed); the later rename kept whichever comes first (`applied` then `merged`, or both `applied`); the title taken from the first message is no person's, so the device's rename is `applied` |
| OE-H22 | 3d: a chat deleted meanwhile; one replaced at the Mac by its first message edited and run again; Main chat's archive; a chat's model; an archived chat unarchived and renamed; a temporary chat renamed and pinned (none of which a page sends); a title blank, and one of 201 characters with a pin; a chat with a daily task archived and renamed with no Main chat and no model; the gate off | `gone` for both (the chat that replaced it unchanged and undated); each refused with a reason (a title: "A chat's title is 1 to 200 characters."; the last: "Add a model in Settings first…", as at the Mac) and nothing changed or dated (the rename with it, the task still in its chat); without the gate: 404, no `offlineChats` feature, and the chat menus' rename and pin date nothing (no `ox.chats.edits`) |
| OE-H23 | 3e: a to-do (with a reminder) and a goal, `todo.delete` and `goal.delete` on their revision, then sent again; a to-do whose reminder went off and waits to go out; another of each changed at the Mac since; confirmed with what the question showed; changed again after the question; one deleted elsewhere; a confirmation that isn't a revision, another field, no revision | Deleted once, devices hear of it, their times gone; the same answer again with nothing more; the reminder taken back with it (cancelled, as the route's delete does), so it doesn't go out; `asks` with the item as it now is, nothing deleted, and asks again (no receipt); confirmed: deleted, once; changed again: `asks` again with it as it now is, then deleted; `gone`; refused with a reason, or unread (400), nothing deleted; the answers kept in 3a's shape |
| OE-H24 | 3e: chats: one quiet since the device saw it (a relay chat); one with a newer message; one renamed at the Mac, then pinned after the question; one archived at the Mac; one with a request working in it; Main chat; a temporary chat; one deleted elsewhere; not a chat as seen; a revision; the gate off | Deleted as its menu deletes it (its relay mark too), devices hear of it, the same answer again; `asks` with the chat as it now is, again until confirmed, then deleted; `asks`, and again once pinned; refused with the archived chat, nothing deleted; `asks`, even confirmed; refused and refused, nothing deleted; `gone`; refused; unread (400); without the gate 404 and no `offlineDeletes` feature |
| OE-08 | 3c: a phone at 390, an approval waiting, the Host away: Always approve, then Approve; a reload (an offline start); then back | Approve and Deny live, the card saying "Your answer goes when your Mac is back"; Approve for this task and Always approve wait ("Answer when your Mac is back"); Approve shows "Approved" at once, marked, the pill counting it, across the reload; given once: the schedule made, the reply written, the mark gone |
| OE-09 / OE-09b / OE-09c | 3c: as OE-08, the card answered Deny at the Mac meanwhile; the request stopped at the Mac meanwhile (the person elsewhere as the Mac comes back); the Host refusing the answer | Not given (no schedule); at the card, once: "This was already answered: Denied." (the card "Denied" as the Host has it) / "This had ended." when the chat is next opened; gone once the chat is left; a refusal said once ("Your answer in “…” couldn't be given."), the card waiting again to be answered now |
| OE-08b / OE-09d | 3c with clear status (`OPENOX_CLEAR_STATUS`, decision 0074): OE-08's and OE-09's flows | As OE-08 and OE-09: the card answered here shows as answered, with "Your answer goes when your Mac is back", across the reload, until the Host gives it; the Mac's answer said once at the card; then the card is one of its request's steps (Activity · N steps), not a card of its own |
| OE-10 | 3d: a phone at 390, the Host away: a side chat renamed, another pinned and the open one (with a daily task) archived, from the side chat menu; a reload (an offline start); then back, the page's reads of the chat list and the renamed chat held from the first change sent, then let go | At once, nothing sent: the new title in its row and its chat's header, the pinned chat first with its pin, the archived chat gone from Side chats and Main chat open ("Side chat archived"), each changed row's second line "Waiting to sync", the pill counting 3; the same across the reload; back: sent in order, each once, the marks gone; while the reads are held, what the Host answered shows at once (the row's new title, unmarked; the old title never back), and the same once they come; the Host has the title, the pin and the archive, and the daily task is in Main chat |
| OE-10b | 3d: two devices at 1280, the Host away: both rename one chat (A later) and B pins it; back in either order (B first, then A first, with another chat); between the rounds the Mac renames the first chat again | A's title and B's pin kept each time; both devices show it; the Mac's later title shows on both and stays as they draw their next changes |
| OE-10c | 3d: a phone at 390 renames and pins a chat away; the chat is deleted at the Mac meanwhile; back; a reload | "“Mia's present” isn't on your Mac any more, so your change to it didn't go." once, by the title it showed here; only the rename sent (the pin went with it); nothing waits; not said again after the reload |
| OE-10d | 3d: at 1280, a card answered and its chat renamed while away; Clear in Data controls over the open chat, still away; then the card's Approve, a rename, a pin and an archive; back, the chat read again, away again and Clear in another tab with nothing waiting; back again, Approve | At once, with no read of the chat list or the chat: the card waits again (no mark), the old title is back in the header and the row, no mark, nothing counted. The copy holding nothing of the chat, nothing done to it can wait: the card's buttons wait for the Mac ("Answer when your Mac is back", none kept), and Approve says so, keeping and sending nothing; the rename and the pin say "Can't do that right now: your Mac can't be reached." and the archive's dialog "The Host can't be reached right now.", the chat as it was. Read again, its card's answer can wait again; the other tab's Clear takes that here at once, the chat still open. Back, Approve given as usual (one request), the schedule made |
| OE-11 | 3e: a phone at 390, the Host away: a to-do ticked, then deleted from its row, a goal from its menu and a side chat from its menu; a reload (an offline start); then back | The tick waiting, then going with the to-do (the pill still counting 1, only the delete kept); each gone at once, the pill counting 3, nothing sent; the chat's question saying where its delete goes; the same across the reload; back: sent in order, each once (the to-do's and the goal's on revision 1, the chat's with what was seen), each deleted on the Host, nothing waits |
| OE-11b | 3e: a phone at 390 deletes a to-do and a side chat away; the Mac renames both meanwhile; back; away again; back; Delete for the chat, Keep for the to-do | Both back as the Mac has them, each with "Changed on your Mac since. Delete it anyway?", unmarked; away, the pill's second line "2 changes need your answer"; Delete sends the chat's delete again with what the question showed, and it's deleted; Keep leaves the to-do as the Mac has it; three changes sent in all, nothing waits |
| OE-11c | 3e: a to-do added, ticked and deleted while away; back. Another added away whose add reaches the Mac with its answer lost (the page's reads of the to-dos held meanwhile); away again, it's deleted; back | Gone with nothing waiting; nothing sent; it never reaches the Mac. The other's add marked `sent`; deleted, it's gone at once with its add and delete waiting (2); back, the add is answered and the delete goes to the to-do the Mac made (revision 1), which is deleted; nothing waits |
| OE-11d | 3e: at 1280 a to-do ticked away; back, its answer in while the page's reads of the to-dos are held; away again before they're read; the to-do deleted; back | Shown ticked, as the Host answered (not the read from before); the delete made on the tick's revision (2), deleted with no question; nothing waits |
| OE-11e | 3e: at 1280 a side chat deleted away, archived at the Mac meanwhile; back; a reload | "“Birthday gift for Mia” was archived on your Mac, so it wasn't deleted. It's in Archived chats." once, by the title it showed here; it stays out of Side chats, archived on the Mac; nothing waits; not said again after the reload |
| OE-05 / OE-05b / OE-05c | The answer lost after the Host applied it; answers of 503, 403, an uncoded 400 and a 200 not naming the change; a page opened while changes wait, with IndexedDB slow | Applied once; kept and sent again, unsaid; 400 `invalid_change` drops it with a toast; sent once the outbox is read, without a reconnect |
| OE-12 / OE-12b | The gate off (a to-do ticked, memory's sheet saved away, a card's Approve, a side chat renamed, a to-do and a side chat deleted); the gate on with a Host whose settings offer neither memory, cards, chats nor deletes; then a quiet drop on To-dos, Goals and Memory | As before (nothing kept or sent; the sheet says the Host can't be reached and keeps the edit; the card says "Answer when your Mac is back" and still waits on the Host; the rename and the to-do's delete say "Can't do that right now: your Mac can't be reached." and the row stays as it was; the side chat's question is the usual one and its delete can't be made); without the offers, memory's sheet, the card, the rename and the deletes as before while a to-do's change waits; the pages still catch up by difference, the line showing while away and hiding once back |
| OE-13 / OE-14 / OE-15 | Clear (Cancel, then Clear) with a to-do's, memory's, a card's and a chat's change and a to-do's delete waiting, a revoked device, signing out mid-send, Clear in another tab while a card's answer is on its way, the gate off (a chat left open on a card answered here); storage, with memory's change, a choice's own answer, a chat's new title, a to-do's delete and a chat's delete among them; security settings, keys and permissions while changes wait; a card's Always approve, a hand-off page, a form asking for a secret, a goal's daily follow-through and a card not on the list (a model provider's delete); "+" in a chat; a side chat with a message waiting to be sent from here, deleted | Clear asks first ("5 changes haven't reached your Mac") and takes them, memory unchanged, the card waiting again on the Host, the chat's old title and the deleted to-do back at once; nothing kept after the others, the open chat's card waiting again at once after the other tab's Clear and with the gate off; nothing in the clear (memory's text, the answer, the card's id, the chat's new title, the deleted to-do's id and title, the deleted chat as seen and the kinds included); those still wait for the Host, the cards saying "Answer when your Mac is back" (Approve and Deny alike on the follow-through and the provider's delete); "+" offers no Model while away (a chat's model waits for the Host); the side chat with a message waiting to be sent: its delete's question is the usual one, and the delete can't be made |
| RA-45 / RA-45c / RA-45d | Through the relay; a card's answer through it (3c) | `POST /api/changes/apply` is served and a change applies; the card's answer is given and the chat's work is relay work, as through the respond route |
| OE-16 (iPhone app) | With 3c installed: the iPhone app on Simulator `ox-1`, recorded: to-dos ticked, a goal edited, memory edited and a card answered while away | Each applied once the computer is back |
| OE-17 | The owner, on a physical iPhone, a day away | His check |
| OE-18 | From the OE-16 journey: a phone at 390 with the iPhone's safe area and a full copy; a schedule and a to-do with a reminder, read once with the Host there; the Host going with the agent's sheet open; the sheet closed and opened again; closed; back | Activity shows the schedule, the reminder and the updates from this device's copy, with no error, as the Host goes and when opened again; the pill dims with the page under the sheet, each tab what a tap on its middle reaches; the sheet closed, the pill on top again; back, the updates show |

## Changes made without the Host execution record

Slice 3a built 2026-12-12 on branch `offline-edits` from `e4e419ec`. Host 12 of 12 and pages 12 of 12 with the default gates and with the owner's; the 11 OE page tests also in WebKit (`OX_ENGINE=webkit`); three code-review rounds (five findings, each fixed with a test; the third clean); the mutations and the page regression are in the commit. Not run: OE-16 and OE-17.

Slice 3b (memory) built 2026-12-12 on branch `offline-memory` from `0294e447`: Host 17 of 17 and pages 17 of 17 (OE- in app-shell) with the default gates and with the owner's (before the later review rounds: Host 15, pages 14, with the rest below); CF 49, OC and FO 30, the workspace's review and memory tests 13, the services memory-sheet test 1, combine-pages 10. Each new case failed before its code (OE-12's memory parts guard the gate and pass before by design). Mutations: Host 23 of 23 caught; pages 14 run, 13 caught, and the capture's own memory-offer check is masked by the sheet's (`waits`), both removed together caught by OE-12. A change is marked as maybe gone only when it can leave (three guards: a save flushes only with the Host there, sending checks it, and a change that didn't leave is unmarked; each alone keeps the mark off, all three removed caught by OE-06c). Untestable here (races): a save checked against what another tab stored just before it, a change re-read as marked before it goes, memory changes applied one at a time, and a change's own file used again when its answer was lost before it was kept. Known limit (Review's preview store): its 2,000 request receipts aren't pruned, so once they're used every kept change's lines go to a file. Screens at 390 English light and 1280 Chinese dark: Memory with an edit waiting, the MEMORY card's mark, Review with a device's suggestions, the kept toast. Not run: WebKit, the page regression, code review.

Slice 3c (a card's answer) built 2026-12-13 on branch `offline-cards` from `9d99bb80`: Host 20 of 20 (offline-edits) with the default gates and with the owner's (now with `OPENOX_REVIEW_CARD` and `OPENOX_CODING_ASK`); pages 21 of 21 (OE- in app-shell) with each; the relay's RA-45 to RA-53 10 (RA-45d new). Card and approval pages the change touches: CS-19 with each gate set, BJ-10/HO-12/ST-08 3, ST-0x 6, the review card's page file 15 (with the owner's gates 14: AQ-06b's gate-off case reads `OPENOX_CODING_ASK` from the environment, and passes with the owner's other gates), the workspace's approval cases (J04–J11, PF-01) 40, services J12 and PX 3, notifications 3, children 22, CR-29, FI-01/05/06 and LS-05/06; typecheck as at the base (44). Each new case failed before its code (OE-12's and OE-15's card parts guard the gate and what never waits, and pass before by design). Mutations: Host 11 of 11 caught; pages 19 run, 16 caught; not caught: the overlay dropping the chat's waiting prompt (seen only in the chat's status with `OPENOX_CLEAR_STATUS`), the capture's own hand-off check (masked: a hand-off's buttons never stay live), and a card answered here twice (another tab's race). No chat form asks for nothing secret today (every Host form asks for a key or password), so a form's values are tested with a card asked through the Profile directly. Screens at 390 English light and 1280 Chinese dark: an approval before and after it's answered away, a choice and a form answered away, a hand-off waiting, the pill counting, the two notes once back, the card as given. Not run: WebKit, the page regression, code review, OE-16 and OE-17. Review round 1: an approval whose Approve writes a permission (a goal's daily follow-through, `options.standing`; and, found in the check, a one-time check in its chat, whose Approve writes that run's consent) was given from a device; such a card is now marked `grants` (with the gate) and waits whole on both sides. With two cases from the mutation run (an answer to a card that was followed by another, and one answer per change), Host 7 of 7 mutations caught, and the page's own check and the card's mark both caught by OE-15. Review round 2: four more cards changed keys, sign-ins or third-party access (a secret's delete and its choice, a provider's delete, an extension's install, a saved-login sign-in), so the rule is now an allow-list: one function (`answerableOffline`) decides from the function whose step asked the card, its kind and the action it approves; the Host marks the waiting card `offline` in the view and decides again when the answer arrives (from the chat's record once it no longer waits); the device keeps answers only for marked cards. No form is answerable today (every chat form is a Host function's, asking for a key or password), so the form parts of OE-H17 and OE-14 moved to OE-H19's refusals. Host 11 of 11 mutations caught; OE-15 catches the device ignoring the mark. Review round 3: running a schedule now restarted a paused one (with the permission pausing keeps), so `ox.schedule.run` is off the list; and a device's Approve for this task on a schedule's create let the task's later create carrying its run's consent skip its card, so each listed action says which answers a device may give (the schedule's create: Approve, Approve once, Deny, Cancel), on the card in the view and at apply time; at the Mac nothing changes. Host 4 of 4 mutations caught; OE-08 catches the device keeping Approve for this task. Regression run (the owner's gates, now with `OPENOX_REVIEW_CARD` and `OPENOX_CODING_ASK`): FO-17 failed, the page reading its open chat again as it started, because 3c read it again on every change to the changes waiting, their load from storage included. The open chat is now read again only when its answers waiting here, or what the Host said of them, changed since it was last read; nothing else 3c added reads at a start or on going live. With the owner's gates FO-17 passes, with FO- 11, CF- 49, OE- 21 and Host 20; with the default gates OE- 21 and Host 20; typecheck as at the base. Never reading it again fails OE-08 (an answer kept before a reload). Review of the fix: the gate turned off now keeps what each chat showed, so a chat open on an answer given here is read again without it; OE-13 leaves a chat open on a card answered away as the gate goes off and sees the card waiting again at once (it does either way: the gate goes off only with the Host's restart, and the page reads its settings and then the open chat as it comes back, so that mutation is equivalent). Mutations of the fix with the owner's gates: reading the open chat on every change fails FO-17; never reading it fails OE-08. The 13 page mutations again on the final code: 13 of 13 caught. Review round 5 (on the fix): Clear (in Data controls, over Main chat, or in another tab) forgot what each chat showed before saying the changes went, so an open chat kept showing a cleared answer; a wipe now keeps it, as the gate turned off does. OE-13 clears in another tab while an answer is on its way, the Host back, and sees the card waiting again in this tab; a wipe forgetting it fails OE-13 there. Not covered, as before the fix: after Clear while the Host is away the open chat can't be read again (its copy is gone), so it shows the cleared answer until the Host is back or the chat is left; 3d draws chats again without a read, which covers it. Round 6 found nothing. Regression, before round 5's fix (686dcace): with the owner's gates (now with `OPENOX_CODE_CAPTURE` and `OPENOX_REVIEW_CARRY` too) 33 files, 1,006 pass, 3 known failures (AS-61/62/63 and MC-23 with fast opening; AQ-06b's gate-off case reads `OPENOX_CODING_ASK` from the environment); every gate off, 1,009 pass. On the final tree OE- passes 21 of 21 with each gate set, and WebKit 21 of 21.

Slice 3d (a chat's title, pin, archive and recall) built 2026-12-13 on branch `offline-chats` from `446a633b`, moved onto 3c's final commit `abf493ce` before the runs: Host 23 of 23 (offline-edits; OE-H20 to OE-H22 new) with the default gates and with the owner's (now with `OPENOX_CODE_CAPTURE` and `OPENOX_REVIEW_CARRY` too); pages 25 of 25 (OE- in app-shell; OE-10 to OE-10d new, OE-12 to OE-15 extended) with each; with the owner's gates FO- 11 (FO-17 among them: nothing 3d adds reads at a start or on going live) and CF- 49. Tests the change touches: the side chat menu (AS-57/58, AS-59/60, AS-59b) 3, the relay 21, children 22, model choice 5, the model picker's page 7, recall 23, combine-pages 10, combine-copy 4, phone-pages 11, linux-host 21, CU-10/11 and PC-01–03; typecheck as at the base (44). Each new case failed before its code (the Host: no `offlineChats` feature, no times kept, `chat.update` answered 400 `invalid_change`; the pages, OE-13's and OE-14's chat parts included: a rename while away couldn't wait); OE-12's and OE-15's chat parts guard the gate and what never waits, and pass before by design. The first OE- run with the default gates failed OE-10b on the test's own race (B's pin checked before it was kept); the test now waits for it. Recall is tested on the Host only (OE-H20): the app shell, where changes wait, doesn't offer it (it's in the classic chat header's menu). A Host with the gate always has rich answers (the gate needs the copy, which needs the app shell), so recall without them can't be reached by restarting the fixture; the route's own check, shared with the chat menus' (`chatChangeUnavailable`), guards it, untested. The Host doesn't record which chat replaced another (a lineage is shared by branches and reruns, and a deleted chat a branch still needs is retired too), so a change to a chat replaced by a message edited and run again is `gone`, said as "isn't on your Mac any more" rather than deleted. Archiving a chat whose recurring tasks have no Main chat to move to and no model to start one is `refused` with the Mac's reason (OE-H22, added after the first runs, failing first with the refusal removed), not a 503 that would hold the outbox. What the Host answered about a change is kept on the page only, at most 100, each dropped once the Host answers a newer read of its list or chat, none after a wipe or with the gate off; OE-10b checks that a later rename at the Mac shows on both devices and stays. Corrections to the design: To-dos are still drawn again by reading them, as in 3a, while chats are drawn again with no read; in the app shell the chat header's title is for screen readers only, so the open chat's new title shows in its row in Side chats (OE-10 checks both). Screens at 390 English light and 1280 Chinese dark: Side chats with a rename, a pin and the open chat's archive waiting and the pill counting 4; the renamed chat open; the note for a chat deleted at the Mac; a card answered and its chat renamed while away, and after Clear, still away (the card waiting again, the old title back, nothing counted). Not run: WebKit, mutations, the page regression, code review, OE-16 and OE-17. Review of the screens: after Clear while away the open chat's card was drawn again with live buttons under "Your answer goes when your Mac is back", but its answer couldn't be kept (the copy held nothing of the chat, which an answer is checked against as it's kept) and a tap said the Mac couldn't be reached. An answer now waits only while the copy holds the chat's own read (`cardsKeptIn`); otherwise the card waits for the Mac like any other, and it's drawn again, with no read, when that changes (Clear with nothing waiting, and in another tab, included). A chat's menu changes after Clear were already refused, as with the gate off: the rename and the pin say "Can't do that right now: your Mac can't be reached.", the archive's dialog "The Host can't be reached right now.". OE-10d now checks both, the card waiting here again once the chat is read again, and Approve given as usual once back. Before the fix it failed (three buttons kept, "Your answer goes…"); with any one of the three redraw parts removed (the card's drawing keyed to it, what a chat's read is drawn with, the redraw on a wipe with nothing waiting), its other-tab Clear fails. OE-08 to OE-15 pass with each gate set; with the owner's gates FO-17 to FO-17e, CF-19, CF-20 to CF-20c, CF-30f, CF-30i, OC-10/11 and OC-10b pass; typecheck as at the base. The after-Clear screens were taken again. Review round 1: the Host refused Main chat's archive but took unarchiving and a temporary chat's changes, which no page sends; it now refuses both ("Unarchiving a chat waits for the Host itself.", "Changes to a temporary chat wait for the Host itself."), nothing changed or dated. OE-H22 checks both (before, each was applied; without either check it fails); Host 23 of 23 with each gate set; typecheck as at the base. Mutation run (26 of 31 caught, two of the others equivalent): what the Host answered of a chat's change, drawn over the reads made before it, wasn't tested (the device not hearing the answer, or the Host answering without the chat, survived), so OE-10 now holds the page's reads of the chat list and the renamed chat from the first change sent and sees the row's new title, unmarked, the old one never back, before letting them go (each of the two fails it: the old title comes back); and OE-H22 sends a blank title and one of 201 characters, refused with nothing changed or dated (without the check the blank one was applied). OE-10 passes with each gate set; Host 23 of 23 with each; typecheck as at the base. Found by the regression (the owner's gates): CS-03 and CS-15 failed, both using a side chat's pin while the Host is away as their example of a change that says once why it can't be made, which 3d's gate now keeps on the device; they now run with `OPENOX_OFFLINE_EDITS` off, set before their fixture and restored after (OE-15 covers what still waits for the Host with it on).

Slice 3e (a to-do's, a goal's and a side chat's delete) built 2026-12-13 on branch `offline-deletes` from 3d's `33c11f3b`, moved onto `81e1fadf` (3d's final `6f31de5a` with the pill fix) before the runs: Host 25 of 25 (offline-edits; OE-H23 and OE-H24 new) with the default gates and with the owner's (now with `OPENOX_REVIEW_KEEP` too); pages 30 of 30 (OE- in app-shell; OE-11 to OE-11e new, OE-12 to OE-15 extended) with each; with the owner's gates CS-03 and CS-15, the side chat menu (AS-57/58, AS-59/60, AS-59b) and AS-43/48 6, FO- 11 (FO-17 among them: nothing 3e adds reads at a start or on going live) and CF- 49. The route's delete of a chat is now the Host's `deleteChat`, shared with the apply route; the suites that delete a chat through it pass: the relay 21, run-limits 19, run-card 11, send-while-working 23, children 22, recall 23, combine-copy 4, combine-pages 10, phone-pages 11, linux-host 21. Typecheck as at the base (44). Each new case failed before its code: the Host's (with only `offlineDeletes` in its settings) answered every delete "This change waits for the Host itself."; the pages' (OE-11 to OE-11e, and OE-13's and OE-14's parts) couldn't keep a delete while away (OE-11d: the tick not shown as the Host answered it). Each added check failed with its code removed: without the refusal of a chat archived since, OE-H24 got `asks` and OE-11e never said it; with an add that may be on the Host taken back like one that never left, OE-11c's delete left it on the Mac; without the page's layer of the Host's answers, OE-11d's tick didn't show as answered and, with that wait taken out, its delete was made on revision 1 and asked about; with deletes kept whatever the Host's settings offer, OE-12's older Host failed; with a chat's queued messages not checked, OE-15's delete was kept. Corrected in the runs: 3a's OE-H6 sent `todo.delete` as a kind that waits for the Host, which 3e takes, so it sends `todo.archive`; OE-H23 read its receipts from the stored revisions, all but the first of which are deltas, and now reads the edits records (four, `applied`, with the items' ids); OE-11b took the to-do's screen with Side chats still open from the chat's delete, and now closes them first; OE-11c's page read the to-dos back from the Mac while the add's answer was lost, so the add showed twice (a gap, below), and its reads are now held then, as OE-11d's are. Behaviours accepted in the design review (12-13): a delete is made on what this device last saw (a to-do's or goal's revision: the read's, or the Host's answer to one of its own changes since, kept on the page only, at most 100, each dropped once the Host answers a newer read of its list, none after a wipe or with the gate off; a chat's last activity, title, pin, archive and recall, compared by value, and a request working in it always asks); changing an item while the Host asks about its delete counts as Keep, and deleting it again as Delete anyway; the pill counts the questions apart ("1 change needs your answer"), while the Host is away (it isn't shown otherwise); a side chat's Delete question while away says "It goes from here now, and from your Mac when it's back, with its messages and files. If it changed there meanwhile, you'll be asked first."; an add marked `sent` before it first goes is kept when its item is deleted, and the delete follows it to the Host's id; a chat archived at the Mac since is refused, with the chat, and said once: "“{title}” was archived on your Mac, so it wasn't deleted. It's in Archived chats." (review round 1, with the add; round 2 clean). Known gaps: a change whose answer was lost, its item then deleted, makes the delete on the revision before that change, so the Host asks once; an item the Host asked about and then deleted elsewhere keeps its question out of sight (counted while the Host is away, and by Clear, until Clear); without rich pages the Goals page doesn't show a goal's question (deleting it again there still answers it); a to-do or goal completed at the Mac meanwhile is asked about under Completed; an add whose answer was lost shows twice if the page reads its list from the Mac before the add is answered again and the Host then goes (deleting either takes the to-do once the Host is back, the other row staying until then), as since 3a. Screens at 390 English light and 1280 Chinese dark (`3e-*`): Side chats' Delete question while away; To-dos, Goals and Side chats with one of each deleted while away, the pill counting 3; the question on a to-do, a goal and a side chat once back; away again, the pill counting the 3 questions apart; after Delete anyway (the to-do and the chat) and Keep (the goal, as the Mac has it); the note for a chat archived at the Mac. From their review the Chinese question now reads "它在你的 Mac 上有了新的改动。仍要删除吗？" (was "它之后在你的 Mac 上有过改动。仍要删除吗？"), as the Delete question's "如果它在那边有了改动" does. Not run: WebKit, the page regression, OE-16 and OE-17. Mutation run (29 of 31 caught): the reminder a device's delete takes back wasn't checked (without `cancelNotice` in the store's delete, OE-H23 passed), so OE-H23 now deletes a to-do whose reminder went off and waits to go out, and checks it's cancelled with it (without it, it's left to go out); and an item's own changes going with its delete weren't (kept, the delete was rebased onto them and still applied), so OE-11 ticks the to-do before deleting it and checks that the pill still counts 1 and that only the delete goes, on revision 1 (kept, the pill counts 2, and the tick goes before a delete on revision 2). Each fails with its code removed; Host 25 of 25 and OE-11 with each gate set; typecheck as at the base.

Follow-ups from the OE-16 journey (12-14), on branch `offline-fixes` from `83056017`. 1. With clear status (decision 0074, on in the owner's Host) a card answered without the Host vanished from the chat, only the pill counting it: clear status folds a request's answered cards into its steps row, which isn't drawn while the request works, and a card answered here is an answered card until the Host gives it. A card whose answer waits on this device, or that says what became of that answer, now stays a card (`arrange` in app.ts); once the Host gives it, it's one of its request's steps, as any answered card. OE-08b and OE-09d run OE-08's and OE-09's flows with `OPENOX_CLEAR_STATUS` (the flows shared with OE-08 and OE-09; with clear status the card the Host gave is read from the steps row). Before the fix both failed at the answered card, never drawn (OE-08 to OE-09b, run with clear status for every case, failed the same way); with only the note folded again, OE-09d fails. OE-08 to OE-09d pass with the default gates and with the owner's, OE-08b and OE-09d in WebKit too (`OX_ENGINE=webkit`); typecheck as at the base (47 at `83056017`, three of them new in run-card.test.ts, not this change's). Screens at 390 English light and 1280 Chinese dark (`fix1-*`): with clear status, the card approved without the Mac, marked; the already-answered note at its card; the given card among its request's steps.

2. The agent's sheet without the Host (the journey's `006`): on a phone the connection pill lay over the sheet's tabs, and Activity said "Not available right now" for all of it, though the copy keeps the schedules and, with a full copy, the to-dos and watches (it never kept the updates, `/api/notifications`, and the tab read them with the rest). As under every other sheet, the pill now dims with the page under the agent's sheet on a phone (styles.css; ungated, like `47fa0b42`'s drawer rule, since it's a layout fix). With a copy on this device, Activity shows what the copy keeps and says of a part it doesn't keep (its updates, or scheduled work never read here) "Available when your Mac is back"; a read the Host didn't answer counts, as the copy's own reads do, so a tab open as the Host goes (before the page knows it's away) shows the same; with no copy it says it isn't available, as before. OE-18 (with a full copy) and AS-22b (with no copy, `OPENOX_OFFLINE_COPY` unset whatever the environment sets: the pill's part is ungated, Activity's isn't) check it at 390 with the iPhone's safe area (without it, in a browser, the pill sits above the tabs). Before the change both failed (AS-22b with a tab under the pill, OE-18 at the tab's error as the Host went); with Activity's fallback waiting for the page to know the Host is away, OE-18 failed the same way (the tab, read as the Host went, kept the error).

2b. Two more from 2's screens (and the journey's `020`): at 1280 the agent's panel said Connected under the agent's name while the header said Offline and the pill that the Mac couldn't be reached, since the panel drew that line once, as it opened. It now says what the header's presence does (in the app shell, whether the Host can be reached) and is drawn again as that changes: Disconnected while the Host is away, Connected once it's back (`refreshMuseConnection`, from `updatePresence`). And on a phone with the iPhone's safe area, the agent's sheet (85% of the screen's height) cut the agent's name under its picture in half, with the Host there or not. The sheet now starts under the header (at most 85% still), so the name shows whole above it, dimmed with the page. Both are ungated, like 2's pill. AS-22b checks both: at 390 with the iPhone's safe area, the name whole above the sheet and under its dim, with the Host there and away; at 1280, the panel's line Connected, Disconnected with the header's Offline, and Connected again once the Host is back. With the sheet's height as before, AS-22b fails at its first check (the name's bottom below the sheet's top); without the line drawn again, waiting for Disconnected. Screens: `fix2b-agent-sheet-chip-390-en-light` and `-chip-away-`, `fix2b-panel-disconnected-1280-zh-dark` and `-connected-`.

2c (fix 4). Activity's updates in the full copy (within decision 0107's point 2, everything but credentials). A full copy now keeps Activity's list of updates (`/api/notifications`, with the chats it names since 3) and their count (`?summary=1`) like its other reads (`fullOnly` in offline-copy.ts, `fullReads` in client.ts); the Host's `notifications` change marks them old, so they're read again in the background as updates arrive or are read elsewhere (`covers`); and where the device fills, the list is read in (`fillCopy`, when the Host keeps updates). So without the Host Activity shows the updates as they last were, and "Available when your Mac is back" stays for a copy that doesn't keep them (a browser that said no, or one that hasn't read them yet). An update's details aren't kept, and opening them marks it read, so while the Host is away what opens them (an update's ⋯, and an update not from a chat) and their Mark read and Check again are greyed and say why when tapped, as a card's buttons do (C8); an update from a chat opens the chat from the copy, where reading it waits for the Host as before. CF-24g (new; its row belongs in the change-feed plan's table) checks it: the list kept; an update arriving and one read on another device read again into the copy with Activity closed; with the Host away both shown from the copy, the second as read; the details greyed and saying why, nothing asked of the Host; an update from Main chat opening it from the copy; and a browser that said no saying its updates are there when the Mac is back. OE-18 now expects the updates from the copy (its list drawn again as the Host goes), CF-28 the list itself in the copy once it's filled, and storage.md says what the copy keeps. Before fix 4's code CF-24g, OE-18 and CF-28 fail (the updates aren't kept). Part by part: without the change linked to the read (`covers`), CF-24g fails at the copy kept current; without the greying and its reason, at the reason (the details open instead, asking the Host); without the reads answered from the copy (`fullReads`), Activity away has no updates to show. In view, the proactive page reads the updates itself for its alerts (at each start and each change), which keeps a kept list current too, so CF-24g's background part runs with the page hidden, as the app is in the background (the first draft, in view, passed without `covers`). For the same reason CF-28 can't tell the fill entry apart: the fixture always has the proactive agent, so every start has read the list before filling would; CF-28 passes without it. It matters for a Host without the proactive agent, where CF-24g now checks it (2d). Screens: `fix4-activity-away-390-en-light` and `-1280-zh-dark` (the updates from the copy, each ⋯ greyed), and `fix4-activity-away-reason-` at both (a tap's reason).

2d (fix 2c). Three more, from 2b's and 2c's screens. (a) At 1280 the agent's panel said a red "Disconnected" while the header's name chip said "Offline" with a grey dot; decision 0064 keeps the connection's states amber or grey, never red. While the Host can't be reached the panel's line now says what the chip does, "Offline" (离线), with the chip's own grey dot (one rule draws both); Connected stays as it was, with its green dot (`connectionLine` in muse.ts; `museDisconnected` is gone). AS-22b's 1280 part checks it: away, the panel's words and dot are the chip's (the words, and the dot's colour, opacity and size), "Offline"; Connected with the green dot before, and again once the Host is back. (b) `cantNow()`'s toasts are info toasts, drawn with a success's check by default, so "Can't do that right now: your Mac can't be reached." looked done. A toast saying what waits for the Host now has the connection pill's sign (toast's `icon` option, also named on the toast as `data-icon`): the pill's warning, amber as the pill is while the Host is away, for Can't do that right now (and its asleep form), Answer when your Mac is back, Start new chats when your Mac is back and a kept file's Available when your Mac is back; and while the page updates from its copy, Updating's sign, grey as the pill's, for Wait a moment: updating. CS-19 (C8, C9) checks the warning and its amber at each greyed thing it taps; FO-10/11 a tap while the page updates, whose toast has the pill's own sign (its drawing and colour). (c) Why CF-28 passed without fix 4's fill entry is in 2c. CF-24g now ends with a device that fills (the iPhone app on Wi-Fi) on a Host without the proactive agent (`OPENOX_PROACTIVE_AGENT` unset for that part, as WR-76b unsets the Computer page): it never opens Activity, the updates are read in, and with the Host away Activity shows them from the copy, the reminder unread and the update read elsewhere read. (a) and (b) are ungated, like 2b, and change the Host's pages: the panel where it's a panel (a browser, the Mac app), the toasts in all three clients. Each failed before its change: AS-22b with the panel's line as 2b left it (waiting for Offline) and with only the grey dot taken away (the panel's dots none, the chip's one); CS-19 and FO-10/11 with the toasts' check (a check, in the info toast's blue) and with the signs in that blue; CF-24g without fix 4's fill entry (the updates never read in), CF-28/28b passing as before. With the gates off and with the owner's 11, AS-22b, OE-18, CF-24g, CF-28/28b, CS-03, CS-15, CS-17, CS-19, FO-10/11, OE-08, OE-08b, OE-10d, OE-12, OE-12b and OE-15 pass 15 of 15, and the workspace's Activity cases 13 of 13; typecheck as at the base (47). Screens: `fix2c-panel-connected-1280-zh-dark`, `-offline-` (the pill reconnecting) and `-offline-settled-` (the pill's amber), `fix2c-toast-cant-now-390-en-light` and `fix2c-toast-updating-390-en-light`. Not run: WebKit, the iPhone app. The file viewer's toast has no case (none downloads a file the copy doesn't keep while away).

2e (fix 2d). Checks for what the mutation run of 1 to 4 left alive (16 of 23 caught), each failing with its mutation and passing without. OE-18 now also has a browser that said no to the full copy (0081's copy), its Activity opened for the first time away: the tasks and the updates it doesn't keep each say "Available when your Mac is back", with no error and never "No scheduled tasks" (a read the Host didn't answer counted as an error, the updates' line gone and the tasks read as none each fail it). AS-22b checks that the pill lies under the sheet's dim (a finger on its middle reaches the dim, not the pill), not only clear of its tabs; and that the panel's line and the header's chip agree at the end of every change as the Host goes and comes back: a panel connected by the stream rather than by the Host disagrees on the way back, before the stream is up again. An offline start can't tell the two apart: the page sets itself offline before it draws the panel. AS-75 also opens a page before Main chat is started again, so its own id for Main chat is the old one and only the Host's word names the new one (without it, "New conversation"); the other way round, the page's id alone, has no reachable case short of the Host failing to look the chat up, and stays equivalent. 6 of those 7 caught. WebKit (`OX_ENGINE=webkit`, the default gates): OE-08b, OE-09d, OE-18, AS-22b, AS-75, CF-24g, CS-19 and FO-10/11, 8 of 8; the three changed cases also with the owner's 11 gates; typecheck as at the base (47).

3. "Original chat unavailable" for Main chat's updates in Activity (the journey's `020`): Activity named an update's chat from the chat list, which leaves out a chat with no message yet, as Main chat was there (only its reminder had gone off in it), a temporary chat (whose waiting card does send an update) and any past the list's first 500. Main chat is now known by its id, and the Host's list of updates names the chats they're about as they now are (`chats`, by id; a chat that's gone isn't there), so Activity names a temporary chat as one and any other chat by its title; only an update from a chat that's gone says "Original chat unavailable". In the screens' AS-75 setup, "Plan a weekend in Big Sur" and "Book a tee time on Thursday for my trip." rightly say so: the test deleted both chats (Big Sur, and the first Main chat, to start Main chat again with no message); the Big Sur chat and the tee time in Main chat were in the other screens' fixture. This is an ungated bug fix: it changes Activity with the gates off too, so AS-75 runs with them off (a reminder gone off in a Main chat with no message says "Main chat" and opens it; a temporary chat's waiting card says "Temporary conversation"; an update from a chat deleted since still says "Original chat unavailable", as the journey's "Book the cabin early." rightly did). Before the fix AS-75 failed on the Main chat row. Its temporary chat (written later) first failed in its own setup: a temporary chat's message can't carry a request identity (message actions refuse a temporary chat, 409), so it now goes without one. With Activity's side reverted, or the Host's (`chats`), AS-75 fails on that row, which then says "Original chat unavailable". Screens: `fix3-activity-temporary-chat-390-en-light` and `-1280-zh-dark`.

4. With all 87 of the owner's gates, OE- in app-shell passed 28 of 32 (with 1 in place). OE-08, OE-09 and OE-09c failed at their last check, which reads the card the Host gave as a card of its own; with `OPENOX_CLEAR_STATUS` it's a step in its request's steps row (OE-08b's and OE-09d's case), so they now run with that gate unset. OE-15 failed in its setup: with `OPENOX_IMPLICIT_PLANNING` (and the proactive agent) a goal's follow-through in a chat the person started takes no card (`implicitStanding` in approvals.ts, by design), so there was none to check; it now runs with that gate unset, as OE-H19 does, whose follow-through and schedule delete it skips too. The offline-edits suite failed six cases with all 87: unlike the page fixture, its fixture didn't set `OPENOX_EVIDENCE_ONLY` off, and with evidence-only answers its scripted chats never asked their cards; it now does, in that suite only. None of these is a product bug.

With 1 to 4 in place, each with the gates off, the owner's 11 OE gates and all 87: OE- in app-shell 33 of 33 each; offline-edits 25 of 25 each; the app shell's cases for the pill, the agent's sheet and Activity (AS-07, AS-12, AS-22, AS-22b, AS-38/39/40/50, AS-43/48, AS-75, WR-05/06, CF-19, CF-21, CF-23, CF-23f) 12 of 12 with the gates off and with the 11, and with all 87 all but AS-38/39/40/50, whose "+" › Model sheet lists no models with them, at the base too; the workspace's Activity cases (both J08s, SJ-01/02/03) 3 of 3 with the gates off, and with all 87 SJ-01/02/03 only, both J08s failing at the base too. AS-22b first failed with the 11 and with all 87, its premise of no copy reading the environment's `OPENOX_OFFLINE_COPY`; it now runs with it unset. Typecheck as at the base (47). Each new or changed case failed before its change (logs in the session's `runsfix`). Not run: WebKit, the iPhone app.

## Merging a device's own agent back by difference packet OA (decision 0105, step 4; decision 0117; gate `OPENOX_COMBINE_DIFFERENCE`, default off, needs `OPENOX_COMBINE`)

A device's own agent keeps its own space and merges back with Combine's rules (0083, 0085), by difference. Each merge by difference leaves a mark of each memory line, goal and to-do it brought or found on the computer (the item there, what the device had and what the computer had, then), kept for good in the import's ledger; the next merge takes only what changed since: a line once, whatever became of it; a goal's or to-do's changed fields one by one through the stores' `applyUpdate` (the latest change wins per field, by the computer's clock, the device's times corrected by its manifest's `createdAt`), each answered once by the store's receipt; a to-do's reminder handed over with its time. What was deleted on the computer stays deleted and is said once. A commit cut off picks up where it stopped and changes nothing twice; Cancel puts back what it set and its marks don't count. Undo stays as in 0083: it puts back the fields a merge set unless they changed since, and (0117) what it took back stays out of later merges unless it changed on the device or the device asks for it again. This iPhone's core takes no merge by difference. Slices: 4a (memory, goals and to-dos; 4a-1 the computer, 4a-2 This iPhone's core and the iPhone app), 4b (chats; 4b-1 the computer and This iPhone's core, 4b-2 the iPhone app), 4c (skills and the agent), 4d (the away space).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| OA-H1 | 4a-1: the gate off on the computer; then on, with a manifest from before, then the device's first merge by difference (all of it there already, found by content), then the same again; This iPhone's core with the gate on. 4a-2: the core's package with the gate off and on | Off: `GET /api/combine` has no `difference` or `last`; a manifest with `difference`, a done goal, a moved to-do or field times is refused (400, unknown field); a merge is today's (no marks; the card counts what was there already). On: `difference` and, for `?device=`, `last` (null, then the last import); a manifest from before merges as today; the first merge by difference is made, marks what it found and says nothing (`quiet`, no card, not listed); then "nothing new" (409 `combine_nothing`, no import). The core offers and takes nothing by difference. 4a-2: the core's package has no new fields with its gate off |
| OA-H2 | 4a-1: an import by difference; the gate off and on again; its 7 days passed; restarts; Data controls Export and Reset | Each item's mark (the item here, its revision, what the device and the computer had) kept for good: through the gate turned off (the import listed and undoable as before) and past the 7 days, with only Undo's own data trimmed (what it brought, its card's record, what it found there already, its lists of changes); still recognised (nothing new; a rename an update); its other entries keep their shape and the new data is in new kinds (`mark`, `goal.update`, `todo.update`), which a build without this skips; Export holds the marks and Reset clears them |
| OA-H3 | 4a-1: memory lines A, B and C from a device; A declined in Review, B accepted, C left waiting; then the device adds D, rewrites B as B2 and removes C; merged again; that import committed again; a new import with the same manifest; later the device has B and C again | Only D and B2 are suggested ("From {device}"); A never again; B stays in memory once and C's suggestion stays waiting; no repeat suggests anything twice; B and C don't come back |
| OA-H4 | 4a-1: a goal and three to-dos brought before; on the device the goal is renamed and done, one to-do renamed, another (its reminder the computer's) given a new time, the third unchanged; here the first to-do is ticked; merged | The goal renamed and done, each field applied once on the goal as it is; the to-do keeps its tick and takes the rename; the new time on the computer's to-do, its reminder pending there and neither taken nor left; no second goal or to-do; the unchanged to-do is here already (the receipt's `already` 1), but the card says "Updated 1 goal and 2 to-dos" and nothing about what was there already (its `already` 0) |
| OA-H5 | 4a-1: one field changed on both sides since the mark, the device's change earlier on one goal and later on another; the device's clock 10 minutes fast; merged again. Then a to-do's notes and a goal's notes changed on both sides, the goal's past its 8,000 characters with the device's lines | The later change wins per field, by the computer's clock (the device's times corrected by its manifest's `createdAt`): the computer's title stays on one, the device's comes on the other; Undo's record has only the field set; the change that lost doesn't come again. Notes (question 5): the computer's stay, with the device's new lines after them; the goal's unchanged, listed under Not moved ("New notes on 1 goal or to-do, too long to add") |
| OA-H6 | 4a-1: a goal and two to-dos deleted here; on the device the goal and one to-do changed since; merged; again; the goal changed on the device once more | Neither brought back or made again; the card's Not moved says "2 things deleted here but changed on {device}"; the unchanged one isn't mentioned; then nothing new; then said again for the goal only |
| OA-H7 | 4a-1: two to-dos brought before without a time; on the device one given a time to come, the other one that went off there already; a new to-do with a reminder; then, moved, a new time | Each reminder taken by the computer (the receipt's `taken`): the time to come pending there, the one gone off kept as sent (no notice here once the timer has run: never sent twice), the new one as Combine's; Undo's record says which it took; once moved, a new time comes with nothing taken or left |
| OA-H8 | 4a-1: the Host stopped just after the store applied a field, before the merge recorded it; the commit asked again; its answer lost and a new import from the same device; a commit that stopped partway (a full disk), cancelled | Resumed at start, nothing applied twice (the goal's revision moves once per field); the same receipt again; the new import plans nothing already brought ("nothing new"); Cancel puts back the field it set, and its marks don't count (the next merge brings the change) |
| OA-H9 | 4a-1: Undo of a merge that added a goal, suggested a memory line and changed a goal and a to-do, the to-do changed here since; the same manifest; the same as an away space's merge asking for them again; Add them again (`again`); undone again, then the goal renamed again on the device | The goal and the waiting suggestion removed; the goal's field put back; the to-do listed as staying; what was taken back left out of the next merge and listed (`takenBack`, question 4), the line not suggested again, the to-do (kept) nothing new; an away space's merge asked to bring it back doesn't (0117); `again` brings all three back; the goal renamed again comes without asking, the others stay out |
| OA-H9b | 4a-1: merge W brings a to-do without a time; it gets one on the device and merge X takes its reminder; Undo of X gives it back; merge Y with something else new | Y leaves the reminder with the device (`left`), as the to-do here has no time: a to-do here only through a mark counts as taken only while it has a time here, so the reminder is never lost on both sides |
| OA-H9c | 4a-1: as OA-H9b to the Undo of X; then the to-do renamed on the device (keeping its time) and merge Y, which changes only its title: its commit stopped just after the title and cancelled; Y again, committed, then undone; then a new title and a new time, the commit stopped after the title and cancelled; the same for a to-do whose own time on the computer went off there (sent) | Y takes no reminder (its record has no `reminder`; its receipt leaves it with the device), and neither the Cancel nor the Undo keeps it (`keep` empty), so the phone gets it back; the commit that never set the new time gives it back on Cancel (`return`), also when the computer's own time there was sent (its reminder isn't the device's); each time the title goes back |
| OA-H10 | 4b: a chat brought before, continued only on the device; the package asked with `after` and `upTo` | Only the new turns and their files are staged and appended to the same chat here (its number unchanged); devices hear `conversation:{id}`; the chat's own mark moves with the messages in one commit; nothing starts the agent here |
| OA-H11 | 4b: a chat continued on both sides; then continued on the device again | A branch at the last merged entry ("{title} (from {device})"), reading the earlier history from the chat it came from; the chat here unchanged; the next merge appends to the branch |
| OA-H12 | 4b: a chat deleted here and continued on the device; one deleted here and unchanged on the device; one deleted on the device | The first comes back whole (the card says so); the second doesn't; nothing is removed here for the third |
| OA-H13 | 4b: title, pin, archive and recall changed on the device since the mark; a rename here later than the device's | Each field taken where the device's change is the latest a person made (3d's rule, `ox.chats.edits`); here's later title stays; an archive moves the chat's daily tasks to Main chat, as the menu does |
| OA-H14 | 4b-1 (amended 12-15): at the write, an idle chat; a chat replying here; one whose turn finished after the preview; a message sent while the step holds a chat; the Host stopped after the part's entries, before the ledger | The idle chat is appended to (the hold got without waiting); the next two become branches, never an append next to a reply; the send lands after the part; after the restart the mark is recorded from the chat's own entries, nothing appended twice |
| OA-H15 | 4b: Undo of a merge that appended to one chat, branched another and added a third; a fourth continued here since | The appended messages taken back: the chat forked at the entry before them, the longer one hidden, its schedules and children taken over by the fork, the earlier import pointed at the fork; the branch and the new chat removed; the continued chat stays |
| OA-H15b | 4b-1 (review round 1): a part appended to two chats, a branch and a new chat; a later merge that only pinned each; Undo of the first; the device goes on in one chat and the branched one; merged; Add them again | The later marks go back to the place before the undone merge (none for the new chat) and keep what was taken back: the next merge lists the two unchanged ones as taken back (not "nothing new"), goes on in the fork and branches from where the chat here was (never from an entry the fork doesn't have; nothing stuck); Add them again brings the part into its fork and the chat whole |
| OA-H15c | 4b-1 (review round 2): a chat brought, appended to, then only pinned; Undo of the first merge (the chat stays, it went on), then of the append; the device goes on. Then another chat added, appended to, only pinned; Undo of the append, then of the merge that added it; merged; Add them again | The later mark is rewound to the mark that counts (an undone merge's, when its Undo left the chat): the chat goes on in its fork from where the first merge left it, with no second copy. The second: what the device has is what was taken back (the first Undo's record kept), so the next merge has nothing new and lists it; Add them again brings it whole |
| OA-H16 | 4b-1 (amended 12-15): chats brought before 4b with attachments, a tool-only group, two turns with the same time and text, and an agent turn that went on after that import | Matched once as a contiguous prefix: the rest appended or branched; the ambiguous one comes whole as a new chat, once; a second merge matches nothing again |
| OA-H17 | 4c (detailed 12-15): a skill brought before 4c and changed on the device, unchanged here: merged (one resource changed, one removed, one added), then Undo, then the same manifest, then Add them again. Then changed on both sides; again, with `{name}-from-{device}` taken. One with a bundled skill's steps, then changed. Edited here between the preview and the commit, once in its steps and once in a resource only. Deleted here. One brought before 4c, edited here, then changed on the device. Its steps read by a run, then the update, then the run's script; a run taking it up as the update writes; the same for one brought before 4c, then its import's 7 days ending; the update's Undo with a run taking the skill up after the dialog; learning counting a use (`after()` writing its `learned.json`) while the update writes (review round 1). The update's Undo while another writer holds the skills' lock, a resource written into the skill meanwhile; a commit stopped after `saved`, the skill edited here, then cancelled; both imports' 7 days ending. The skills' lock held: an agent's move out of a skill's folder, the skill's folder removed (`rm`, recursive), and a learned skill's evidence saved (`ox_evidence_skill`). The Host stopped after `saved` and after `written`; Undo stopped after the earlier steps came back. Another device finding the updated version, then both Undos. Undo's 7 days ending | Updated, resources as the device's, keeping its `learned.json` and on/off state; the files from before kept as Profile content (`combine/before/{import}/{name}`); Undo restores the earlier steps (the same `learned.json` and state) and drops them; what it took back stays out, listed, until asked for again. Then added as a copy (the next free name when taken; the next merge updates the copy); the bundled one kept once, then added beside it, never replaced; each edit kept and the device's added as a copy; the deleted one stays deleted, listed once; the one brought before 4c is counted from the fingerprint that merge saved, so the edit stays and the device's comes as a copy. A skill in use isn't updated: the commit doesn't wait, the run keeps one version throughout, no files from before are kept, and the card lists it under Not moved ("Changes to 1 skill, because it's in use right now: they come with the next combine"), so the merge isn't nothing new; the next merge updates it; one brought before 4c gets a mark where that merge left it, so it's still updated, not copied, once that import's record is trimmed. The Undo leaves a skill in use as it is (`kept`: "in use right now", the toast too) and keeps its files from before until the import's 7 days end. The Undo that finds the skill changed under the lock (its full fingerprint) leaves it as it is (`kept`: edited) and keeps its files from before; the cancelled commit keeps the edit and its files from before too; both go when their imports' 7 days end. Learning's write waits for the skills' lock, and neither write is lost. The move, the removal and the evidence's three files wait for the lock, nothing of the skill touched until it's free, and then each is done. Each restart resumed once at its phase, the files from before never written again; the interrupted Undo finishes. The shared version left by the first Undo, which hands over its files from before, so the other's Undo restores the earlier steps; past the 7 days the files from before deleted and the marks kept |
| OA-H18 | An iPhone and an iPad merging into one computer in turn, each twice | Each merges by its own marks; 409 while the other merges; Undo of one keeps what the other brought too (0083 part 3a) |
| OA-H19 | 4a-2: This iPhone's core: a goal and a to-do made with the gate off; the core started again with it; the goal renamed (and its notes changed), the to-do ticked, a to-do made and given a new time, its reminder moved to a computer, a goal made and done; the package asked by difference; the phone's first merge into a computer; an away space's package asked by difference | Each goal's and to-do's `times`: what was made before the gate, its last change for each field; then only the field that changed dated anew, when it changed (a to-do's time as `due`; no times for notes); the done goal listed (`completed`) and the moved to-do too (`moved`); the computer takes the manifest; the done goal and the moved to-do (another computer's reminder, as far as this one knows) don't come to it, the rest does; the away space's package isn't by difference (4d) |
| OA-H20 | 4a-2: This iPhone merged back from its own core, as the app does it: memory, two goals and three to-dos (one with a time); its first merge by difference; then on the phone a goal renamed and done, a to-do ticked, one given a time, the one whose reminder the computer took a day later, a new memory line; merged again; at once again | The first merge brings it all (the reminder the computer's; no `since`); the second: `since`, nothing added, 1 goal and 3 to-dos updated, the one new line to review; only the to-do whose reminder is still the phone's held, then the computer's (`taken`); on the computer each change once and nothing twice, both reminders pending there and neither sent on the phone; the third: "nothing new", no import |
| OA-H21 | 4a-2: from This iPhone's core, a merge that renamed a goal and gave a to-do a time; Undo on the computer; the phone returns the reminder; merged again; Add them again (`again`) | Undo hands the reminder back (`return`), which the phone sends again; the next merge has nothing new and lists what the Undo took back (`takenBack`: the goal and the to-do), with no import; Add them again brings both, the reminder held and taken once more |
| OA-H22 | 4a-2 (review round 1): from This iPhone's core, two to-dos whose reminders a merge took, both gone off on the computer; that merge undone; one given a new time on the phone; merged again; Add them again; each of those merges undone | The Undo keeps both reminders the computer's (`keep`): the phone stops them for good, and the to-dos go. The changed one comes by itself (changed after the Undo), its new time going off on the computer (it isn't the phone's to send); the other is listed as taken back, and Add them again brings it, its reminder kept as used (no 409). Each merge's Undo gives back only a reminder it armed (the changed one's) |
| OA-H22b | 4a-2 (run): from This iPhone's core, a to-do brought without a time, given one on the phone; the next commit sets it on the computer and stops (the Host stopped); a to-do added on the computer meanwhile (its reminders checked again), so the time goes off there; the commit cancelled; the phone moves what Cancel keeps; a later time on the phone; merged again | Cancel keeps the reminder the computer's (`keep`: it went off there), the time goes back to none, and the phone stops it for good. The later time comes by itself and goes off on the computer (`pending`), not on the phone; the receipt takes and leaves nothing. A computer holds a reminder by a Cancel's `keep` as by an Undo's (a cancelled import has no receipt and leaves no marks), so its new time isn't taken as used and lost |
| OA-H23 | 4a-2 (review round 1): one iPhone merging into two computers: a to-do brought to both without a time; given one, merged into the first (which takes its reminder); two later times, each merged into the second; that merge undone; then merged into the first again; then the first's two merges undone (the reminder is the phone's again), the to-do renamed on the phone and merged into the second before its time | The second takes each new time as used and its Undo puts the earlier time back as used (the reminder is the first's, known from the first's own receipts), so it never goes off on both; the first arms the newest time. Review rounds 2 and 3: back with the phone, the reminder isn't taken by the second, which has the to-do only as used (and with an earlier time): it's left with the phone (`left`), which goes on sending it, both when the to-do was renamed and when it's unchanged and only a memory line is new (the commit keeps the phone's held reminders for every to-do whose reminder it still has) |
| OA-H24 | 4b-1: This iPhone's core; a chat with two turns, then one more; the package asked with `after` and `upTo`, then `after` an entry not in it; a chat over 20,000 entries, and a fork of one; the manifest with `difference=1` alone, then with `chats=1`; a title renamed on the core | Each turn names its entry; the part holds only the third turn; 409 `mark_missing`; the long chat and the fork read whole, nothing dropped; chat `upTo`, `turns` and `times` only with `chats=1`; the rename dated |
| OA-H25 | 4b-1: mixed builds: a manifest without chat marks (build 24) to a 4b computer; the core asked without `chats=1` (a 4a computer) | Chats merged as today, whole, the rest by difference; nothing refused |
| OA-H26 | 4b-1: uploads that don't fit the plan: a whole package for a part, another `upTo`, no range; a chat that went on on the device after the preview; a commit naming a chat `lost` after three earlier merges of it; the Host restarted; two more merges; then Undo of the import that recorded the reset | Refused, 400 `part_mismatch`; the part cut at the manifest's `upTo`, and the rest comes next time; after the reset, the next merge brings the chat whole, once, and the one after by difference; the reset survives the restart and isn't matched once; its Undo makes the earlier marks count again |
| OA-H27 | 4b-1: the Host stopped after a branch's fork, and during Undo after the fork, after pointing and after retiring; two Undos in a row; a message sent while Undo holds the chat; Undo of a chat replying here | Each resumed at its phase; one branch, one fork; the ledger, marks and card point at the live chat; nothing twice; the send goes to the fork; the replying chat stays, its reply not aborted |
| OA-H27b | 4b-1 (review rounds 2 and 3): Main chat and a side chat brought with Move, each appended to; Undo of the side chat's part cut off once its fork took its place ("pointed"), with a waiting message run in the fork, and of Main chat's, with the morning note's schedule, cut off after `replaced` moved the schedule to the fork, which had Main chat's role by then, before "pointed" was saved (the journal says "forked"); each chat busy when the Undo goes on at start | Each chat gets its place back and keeps its part: what was pointed at the fork (ledgers, marks, cards, schedules, children, waiting messages) points at the chat again, whatever the phase, so the morning note is Main chat's again, and Main chat's role goes back; the fork goes, or, with a message run in it, stays an ordinary chat that's no longer the Undo's; GET /api/combine/forks/:id names none |
| OA-H27c | 4b-1 (review round 4): two chats, each appended to by its own merge; one's Undo cut off once its fork took its place ("pointed"), the other's once its fork was made ("forked"); each fork, a second chat of that name, deleted here while the Undo waits; then the Undo goes on | It ends undone with the chat listed as staying: the chat isn't removed (nothing reads its history any more, so it would go for good) and keeps its place and its part, one chat of that name; what was pointed at the fork (the first merge's chat and mark) names the chat again; nothing is taken back, and GET /api/combine/forks/:id names none |
| OA-H28 | 4b-1: Undo of a part appended to Main chat (brought with Move), after a goals-only merge added its card there; before that, a merge with new messages after that card; then a merge carrying a title the device changed before the title here changed | The card isn't the chat going on: the messages are appended, not branched; the fork is Main chat, with the chat's parent, family, field times and the later card; the newer title here stays |
| OA-H29 | 4c, the agent: the name changed on the device and SOUL changed only on the computer: the name accepted; next, the name changed again and kept as the computer's; then nothing changed; Undo of the name change; then the name changed alike on both sides, then here only; mixed builds with real requests (build 24's app against a 4c computer; a 4c app against a 4b computer and a 4a computer) | The question only about the name (`differs`: name; `changed`); the commit writes the name alone, and the computer's SOUL stays; the kept name not asked again; no question, no import; Undo restores the name and records it (`agent:name` taken back); renamed alike, nothing asked and nothing new, but a merge that says nothing marks the name (`quiet`), so once renamed here it isn't asked about; as today in each mixed pair (the question about every part that differs, the skill added), nothing refused |
| OA-01 | 4a-1 (4b adds chats): the computer's Main chat after a merge by difference, at 390 in English light and 1280 in Chinese dark | The card says only what changed: "Changes since {date}.", or its time when the device last merged the same day ("Changes since 2:41 PM."; not on a device's first merge); added; "Updated 1 goal and 1 to-do."; memories to review; under Not moved, "1 thing deleted here but changed on {device}"; nothing about what was there already, and (after the device's first merge) nothing every combine says (what never moves, keys not chosen, Tabs kept); a merge with nothing new makes no card. 4b: new messages in n chats; the branch, with Open; the chat that came back |
| OA-02 | 4a-1 (4b adds forks): Undo from the card and from Data controls | The dialog lists what it added and "the changes to 1 goal", and the to-do changed here since as staying; Data controls' row says what came by difference ("{date}, {time} · 1 goal and 1 memory to review · 1 goal and 1 to-do updated"), each row with its time, so two from one device on one day are told apart. 4b: new messages; the open page taken to the fork |
| OA-03 | 4a-1 (4b adds chats): Suggested changes and labels after a second merge | No second suggestion for a line declined before; the lines waiting "From {device}"; "From iPhone" on the goal it added. 4b: on a chat a merge added to, for 7 days from that merge, and on a branch |
| OA-04 | 4a-2: This iPhone's Where OpenOx runs page after a combine (the app's bridge gives each computer's `last`), in English light and Chinese dark | The Combine row's second line says "Last combined {date}", or "Last combined at {time}" when that was today; a computer it never combined into keeps "Add this iPhone's chats, memory and plans to it…" |
| OA-05 | 4b-1 pages: the card, the Undo dialog and Data controls after an append, a branch and a chat that came back, at 390 in English light and 1280 in Chinese dark | The lines above, each drawn alike (the branch's too, with Open beside it); "continued here since" in the dialog; no "already here" count |
| OA-06 | 4c pages: the card, the Undo dialog and Data controls after a skill update, at 390 in English light and 1280 in Chinese dark; then the Undo dialog while a run uses the skill | "Updated 1 skill." (「已更新 1 个技能。」), with no "already here" count; the dialog's "Comes back as it was": "the earlier steps of “Packing”" (「“Packing”之前的步骤」), and nothing to remove; "1 skill updated" (「已更新 1 个技能」). With the skill in use: Will be removed, "Nothing." (「没有。」), and Stays, the skill, "in use right now" (「正在使用」); nothing comes back |
| OA-20 (iPhone app) | 4a-2/4b: This iPhone, in English light: Combine into an isolated computer; Use it again; continue Main chat and a side chat, rename a goal, tick a to-do, add a memory line; Combine again from Settings › Where OpenOx runs; then (Use it again) once more at once | The choice and the preview say "Since you last combined on …" and count only those changes; Done; the computer has one "Main chat (from iPhone)" with the new messages, the goal renamed, the to-do ticked and one new suggestion; the third time: "Nothing new since …", no import |
| OA-21 (iPhone app) | 4a-2/4b: This iPhone, in Chinese dark: the second Combine stopped partway (the app closed; the computer asleep); Continue; the commit's answer lost | Continue sends only what's missing, cut at each chat's mark; the commit is read back; nothing comes twice |
| OA-22 (iPhone app) | The away space (4d): the Mac asleep and back twice; the first time, the computer's to-dos are full; the away memory has two lines folded into one source; a to-do the Mac has too, whose notes can't be combined with the Mac's (too long), cleared on the Mac before the second return | Each return brings only that time's chat; the left to-do stays, its reminder going off on the phone again, and goes with the next return; the to-do left as too long stays with its reminder still held (the Mac's reminds), and comes once its notes fit; both folded lines removed; no chat twice |
| OA-23 (iPhone app) | The away space (4d): the commit's answer lost and the app relaunched while the computer can't be reached; the app killed before the tidying, and again halfway through it; a message to the away agent while the freeze holds; the computer undoing the import before the app came back; leftovers kept while the computer stays connected for 10 minutes; a left to-do's reminder tapped; a to-do changed while the package is read (a test build's edit) | Frozen until the receipt is read back; tidied once, each delete counted once (an item already gone counts as deleted); the message waits until the tidying is done, then goes to a new away chat; the undone import tidied from its receipt; no further import while connected; the tap opens the to-do; the changed to-do stays in the space (newer than its version), and the computer has it as changed |
| OA-24 (iPhone app, amended for 4d) | The gate off in the app's build; a computer without 4d (no `items`); an import begun by build 24 and finished by build 25 | The space emptied after each return, as 0085 (WR-70 to WR-79 unchanged) |
| OA-H30 | 4d, Host: an away import with a chat, memory lines (two folded into one source, one too long), goals (one matching a goal here by title but with other notes, one matched at the preview and renamed here before the commit) and to-dos (one matching a to-do here whose notes and the device's are too long together), with the computer's to-do store full for one; Undo; the gate off. The away core's side: its memory tidied by source after a return; a to-do kept in the space after its chat was tidied away, and a Remind me instead one | `items`: brought (the chat, the line, the goals, the matched goal with its notes added here, the renamed one's as a new goal, the to-dos that fit), already (a line here), left (the long line, the to-do the full store can't take, `full`, and the matched to-do, `long`, which keeps its notes here and reminds here; both reminders left with the phone, and the app gives back only the `full` one's); the receipt the same after Undo, which takes the notes back; with the gate off, no `items` and the notes as today. The away core removes each source's lines whole at the revision sent, answers done once none is left, refuses a line written since (409 `memory_changed`); This iPhone's core and an away core without the gate don't take it (404). The kept to-dos' reminders open the to-do once the chat is gone; with the chat, on This iPhone's core and without the gate, the chat (or the check) as today |
| OA-25 | The owner, on a physical iPhone with his Mac, only with his approval and after a Data controls export (as WR-84): Use it again, a day's use, Combine again; the Mac asleep and back twice | His check |
| OA-26 (iPhone app) | 4a-2 (review rounds 1 and 2): This iPhone combined into a computer, then again into it and into another; the first combine, still undoable, undone there; This iPhone put away (the latest combine's backup); Use it again | The app watches each combine that can still be undone, not only the latest. The first's Undo is treated as the latest's would be: its reminder is kept to give back, the backup is kept with no end date (it now holds the only copy of what that Undo took back) and Use OpenOx on this iPhone again? is asked; Use it again gives the reminder back. The backup is deleted at its date only once no combine it's the copy for is unsettled. Review round 3: This iPhone combined into the other computer again (put away until a date), then the first computer left with Also remove: its earlier combine is let go and the backup is kept with no end date, as an Undo there can't be seen any more. Review round 4: a combine into a third computer that then doesn't answer, its Undo date passed (in the app's record) before the next combine: that next combine still keeps it to watch, and its Undo there, made meanwhile, is seen once the computer answers (the backup kept, Use it again asked) |
| OA-27 (iPhone app) | 4b-2, English light then Chinese dark: This iPhone combined into an isolated computer that merges chats by difference; Use it again; Main chat and a side chat continued on This iPhone; a third continued on both; a fourth deleted on the computer and continued here; Combine again from Settings › Where OpenOx runs; Undo on the computer; Combine again; Add them again | The first combine asks the core with `chats=1` and sends each chat up to its place (`upTo`). The choice counts the four chats; the preview: "n new messages in 2 chats" (「2 个对话中的 n 条新消息」) under Will be updated, the branch note for the third ("“…” continued on {computer} too, so this iPhone's new messages will go in a branch there."), the fourth under Comes back ("“…”, deleted on {computer}"), nothing under Will be added; progress counts the four chats that go. On the computer, the new messages in the same two chats (their numbers unchanged), one branch, the fourth back, and the card's line. After the Undo, Nothing new with "Taken back" listing the chats (Main chat as the computer shows it) and Add them again, which brings them back; no chat twice |
| OA-28 (iPhone app) | 4b-2: Main chat and a side chat continued on This iPhone; the combine stopped while sending the second chat's part (the computer stops answering once the first is staged; the app closed), then the app relaunched; Continue. Then a chat continued and a Debug build launched with `-OXMarkMissing <its title>` (This iPhone's core answers `mark_missing` for it); Combine; then without the switch, Combine twice | Continue sends only the missing chat's part, cut at its mark; each chat's new messages on the computer once. The missing-mark chat is left out at once (not taken for a busy chat, not asked again) and named in the skip's `lost`; the chat there stays as it was. The next combine brings it whole, once, as a new chat beside it (Will be added: 1 chat); the one after has nothing new |
| OA-29 (iPhone app) | 4c, with 4b-2's journey (parts 4 and 5, English light then Chinese dark): the computer lists `skills` and `identity`; the skill the first combine brought changed on This iPhone and the agent renamed there; Combine again; Use the iPhone's; then the skill changed on the computer and again on This iPhone; Combine | The package asked with `merges`. The choice counts 1 skill; the preview: "1 skill" under Will be updated (「1 个技能」), nothing under Will be added, and the question about the name alone ("Since you last combined, you named your agent Aria on this iPhone; on {computer} it's Ava. Which name should it keep?"); the computer has the new steps and the name, its card "Updated 1 skill.". Then the note under Will be added: "“trip-planner” changed on {computer} too, so this iPhone's version will be added as “trip-planner-from-iphone”."; no question; the computer keeps its steps, with the copy beside them |

## Merging by difference execution record

Slice 4a-1 (the computer's side of 4a) written on branch `device-merge` from the installed `83056017` (step 3 complete): the Host in `apps/linux/src/vm/combine.ts` and `combine-format.ts`, the to-do store's `reminderUsed` on `applyUpdate`, the pages in `apps/linux/web/combine.ts` with English and Chinese copy; OA-H1 (the computer's half) to OA-H9, OA-H9b and OA-H9c (review rounds 1 and 2) in `combine-difference.test.ts`, OA-01 to OA-03 (4a's parts) in `combine-pages.test.ts`. Run 2026-12-14. Fail-first: each new case failed without its code: OA-H1 to OA-H9c on the base code (OA-H1 at the missing `difference`, the rest at the manifest's unknown field); OA-01 to OA-03 there, and with the Host's code but the pages at the base at the missing "Changes since" line; OA-H9b without review round 1's fix (the reminder `taken`), OA-H9c without rounds 2 and 3 (`keep` at the Cancel; on the Undo path the record's `reminder`) and without round 3 (`keep` for the computer's own sent reminder). Then each with the default gates, with the owner's 11 run gates plus `OPENOX_COMBINE` and `OPENOX_COMBINE_DIFFERENCE`, and with all 87 plus `OPENOX_COMBINE_DIFFERENCE`: combine-difference 11 of 11 each; combine-pages 11 of 11 (default, 11); combine 39 of 39 (default, 11); combine-copy 4 of 4 each; offline-edits 25 of 25 (default, 11); linux-host-workspace's to-do, goal and reminder cases 54 of 54 (default, 11); phone-pages 11 of 11 (default; with the 11, WR-68 once on a Playwright error, then passing, and passing at the base). With all 87, what fails fails the same at the base: combine-pages' own setup (`OPENOX_PROVIDER_SIGNIN` checks the fixture's made-up Google key with Google; with the other 86, 11 of 11), combine's WR-58k, offline-edits' 6 chat and card cases, the workspace's 23 and phone-pages' 4 (a first run also had WR-25h and WR-68, which passed twice alone and in the file again). Typecheck: 47, the base's set (4 new ones on these lines fixed first). Screens: 390 in English light and 1280 in Chinese dark, and the card also at 1280 in English light and 390 in Chinese dark. Then, from the screen review: the card's "Changes since" says the time when the device last merged the same day, and each Data controls row its time (OA-01 and OA-02, now with a third merge the same day as the second and the first two days earlier).

Mutations, 2026-12-14 (the 37 in `mutations-4a1.py`): 33 caught at first, but the OA page case failed with no mutation: it built its expected date and time with Bun's Intl, which writes "Dec 15 at 12:51 AM" where Chromium writes "Dec 15, 12:51 AM" (the page was right), so its 8 page mutations proved nothing. Its expected dates and times (and WR-55's row) are now made by the page's own Intl. Four survived, each now with a check that fails with it: a memory line an Undo took back suggested again (OA-H9's merge now suggests a line too, and the next merge must leave it out until asked again); a reminder that went off on the device sent again here, by the merge or by the store (OA-H7: no notice for it once the timer has run, as WR-44b checks); and the card counting what was here already (OA-H4 now has a to-do unchanged since its mark: the receipt's `already` 1, the card's 0). Then 4 of 4 caught, each at its new check; the page case's baseline passing and its 8 mutations caught, each at its own line. combine-difference 11 of 11 and combine-pages 11 of 11 with the default gates and with the 11 plus `OPENOX_COMBINE` and `OPENOX_COMBINE_DIFFERENCE`; typecheck 47, the base's set.

Slice 4a-2 (This iPhone's side of 4a) written on branch `device-merge-2` from `676b3e79` (the stack: 4a-1 on the OE-16 fixes, and a reset fix), then rebased onto `kept-pages-2` (`76939709`: 2d-1 and 2d-2 on main `57e67a9a`; iPhone build 24 is 2d-2's) and run on 2026-12-15: the core in `apps/linux/src/vm/combine-package.ts` (the package by difference, with `?difference=1` and the gate), `host.ts` (fields dated with the gate on This iPhone), the stores' `fieldTimes()`; the computer's plan leaves out a `moved` to-do it has no mark of (found while writing OA-H19: it would have come with a second reminder); the page's Combine row in `apps/linux/web/settings.ts`; the iPhone app (build 24, `OX_COMBINE_DIFFERENCE`, default off) in `iOS/Combine` (the choice and preview since the last merge, Will be updated, Deleted on {computer}, Taken back with Add them again, Nothing new, Done's "changes since", the reminders held without `moved` ones, the Hosts record's `lastCombined`, the bridge's `last`). Cases: OA-H1's phone half and OA-H19 to OA-H21 in `combine-difference.test.ts`, OA-04 in `phone-pages.test.ts`; OA-20 and OA-24 are the Simulator journey's. Code review round 1 found three reminder bugs, each fixed with a case written to fail first: a to-do whose reminder went off on the computer before that computer's Undo kept it could never come again (OA-H22; it now comes back, its time going off there if still to come, else kept as used, and an Undo gives back only a reminder its merge armed); one iPhone merging into two computers made both send a moved to-do's new time (OA-H23; a computer arms it only if its own receipts and Undos say the reminder is its, and otherwise takes it as used, its Undo too); and the app followed only the latest combine's Undo (OA-26, the journey's; it now watches each combine that can still be undone, and Use it again gives back what any of them returned, from the archive too). Round 2 found two more, each with a case written to fail first: an earlier combine undone left the backup's end date, so the backup holding the only copy of what that Undo took back would have been deleted (OA-26; it's now kept and asked about, as for the latest, and deleted only once every combine it's the copy for is settled); and a computer took a reminder back from the phone for a to-do it has only as used (OA-H23; it's left with the phone while the phone's is still to come). Round 3 found two more: the commit kept the phone's held reminders only for the to-dos it adds or updates, so a used copy unchanged since still took one (OA-H23, its unchanged case; it now keeps them for every to-do whose reminder the phone still has); and an earlier combine whose computer was removed from the app was let go without keeping the backup (OA-26; it's now kept with no end date, as for the latest). Round 4 found one more: a new combine dropped the earlier ones, and the one before it, once past their date, though their computer may not have answered yet (OA-26; they're kept until their computer settles them).

Run, 2026-12-15 (on `76939709`). Fail-first, each new case against the base's code (`76939709`, the tests kept): OA-H1's phone half, OA-H19, OA-H20, OA-H21, OA-H22, OA-H22b, OA-H23 and OA-04 fail, each at its own assertion; on 4a-2's code without each review fix: OA-H22 without round 1's first (the to-do changed after the Undo doesn't come), OA-H23 without round 1's second (the second computer arms the moved time: `pending`), without round 2's (the used copy takes the phone's reminder) and without round 3's (the unchanged to-do's reminder taken); the iPhone app without round 2's, 3's and 4's Swift fixes (each reverted in its own build) fails exactly OA-26's checks for it in the Simulator journey, and nothing else. Running found five things, each fixed: OA-H23 looked its to-do up by the old title after the rename it merged (a test fix); the Swift had three overlapping accesses to `putAway` (`giveBack` joined in one expression), which the first build refused; the Add them again switch couldn't be found by its accessibility identifier (`combine.add-again`), as the identifiers set on its section and on Nothing new's form replaced it (both removed; the journey now turns it on by it); the journey's helpers made with `const` weren't defined yet when its steps ran (its main part moved to the end); and the mutations' only survivor (an Undo's or a Cancel's `keep` not counted as this computer's) showed `keep` is the only record of a reminder a Cancel kept, as a cancelled import has no receipt and leaves no marks: OA-H22b now checks it, and catches the mutation. Results: combine-difference 17 of 17 with the default gates, the stack's 16 plus `OPENOX_KEPT_PAGES`, and all 90 owner gates; combine-pages, combine, combine-copy, offline-edits, linux-host-workspace (to-dos, goals and reminders), phone-pages and phone-host all pass with the default gates and the 17 (WR-68 once died on a Playwright error and passed alone); with all 90, the failing cases are the base's own (the same set at `76939709`, or fewer: combine-pages' setup with `OPENOX_PROVIDER_SIGNIN`, 11 of 11 without it on both; WR-58k; 23 workspace cases; 5 phone-pages cases; one phone-host case). Typecheck 47, the base's set. Mutations 26 of 26 (`mutations-4a2.py`, on an APFS clone). The iPhone app (Debug build 24, `OX_PHONE_HOST`, `OX_PHONE_FALLBACK` and `OX_COMBINE_DIFFERENCE`), on Simulator ox-1, recorded: part 1 in English light 50 of 50 (OA-20, OA-04, OA-H21 in the app, OA-24's computer half, OA-26 with its earlier, leave and late steps), part 2 in Chinese dark 18 of 18; OA-24's app half, with a build without `OX_COMBINE_DIFFERENCE` into a computer with the gate, 17 of 17: every combine today's and whole, no "since", no Nothing new, no last-combine record, the Where OpenOx runs row unchanged. Copy, after the owner's review of the frames: a merge by difference's preview no longer says what's there already (it counted everything unchanged since the last combine; the computer's card shows none), while a first or whole combine still does (the journey's computers now have one of This iPhone's memory lines, so both are checked); and Taken back says the time when it was today ("Taken back at 7:14 AM", 「今天 7:29 撤销的内容」), the date otherwise, as "Since you last combined" does. Rerun: part 1 51 of 51, part 2 21 of 21 (now with Undo on the computer and what it took back, in Chinese).

Slice 4b-1 (the computer's side of 4b, with This iPhone's core's package by entry) written on branch `device-chats`, 2026-12-15: the Host in `apps/linux/src/vm/combine.ts` (a chat's mark, the plan's steps and `parts`, append, branch, back, match once, fields, `lost` and its reset, Undo by a fork with its recorded phases, `GET /api/combine/forks/:id`), `combine-format.ts` (a chat item's `upTo`, `turns` and `times`, only by difference), `combine-package.ts` (the core's chat places with `chats=1`; a chat's package by entry), `conversation-package.ts` (each turn's `entry`; `groupKey`), the Profile (`exportSource` by range, read whole; `packagePlace`, `holdIfFree`, `appendImported`, `branchImported`, `forkBack`, `importedGroups`, `importedPart`), `host.ts` (a chat's fields dated with `OPENOX_COMBINE_DIFFERENCE`; the messages waiting for a chat an Undo replaced go to its fork), and the pages in `apps/linux/web/combine.ts` and `app.ts`, with English and Chinese copy. Cases: OA-H10 to OA-H16 (OA-H14 and OA-H16 as amended) and OA-H24 to OA-H28 (OA-H27 in two tests) in `combine-difference.test.ts`; OA-05, with OA-01 to OA-03's 4b parts, in `combine-pages.test.ts`. OA-H28 checks the fork's field times with recall, as Main chat's title isn't merged. Not run yet: written while a long regression held the machine, each meant to fail on 4a-2's code. No case yet for an Undo's fork taking over the chat's schedules and children (`conversationReplaced`, as `rerun` uses it) or its read state.

Review round 1 of 4b-1 (2026-12-15), each fix with a case written to fail first, not run yet (the regression still held the machine): (1) a merge that only changed a chat's fields copied the place of the merge before it, so undoing that one left the later mark at entries the fork doesn't have (the next merge branched from one and the commit stuck, or said nothing new and never offered the part again); an Undo that takes back a chat's part, branch or whole chat now puts later marks back at the place before it, with what it took back (`taken`), and a branch is planned and made only from an entry the chat has (otherwise the chat comes whole) (OA-H15b). (2) A message sent to a chat an Undo holds, after its waiting messages went to the fork, was dropped with the chat; they're moved again once the chat is removed, and the Host hands what waits for a chat an Undo replaced to its fork instead of dropping it (OA-H27, a second message sent just before the removal). (3) An append with field changes, cut off by a restart while setting a field, recorded its part twice; each step's entry is now recorded once (OA-H14, a pin with a turn and the Host stopped as it sets the pin). (4) A manifest with `chats=1` read every chat whole, and the computer read a chat whole to find a part or what an import brought; This iPhone's core now reads a chat a page at a time, once, then only its new entries, and the computer reads from the newest entry back to the part's place, or from the start only as far as an import's messages, and an Undo's fork only after its place. (5) The Undo dialog no longer respaces Chinese chat titles inside its list, and a chat without a title stays as Main chat.

Review round 2 of 4b-1 (2026-12-15), not run yet either: (1) a resumed Undo that found the chat busy (a schedule that ran as the Host started, or a rollback that stopped) ended with its fork half in the chat's place; it now gives the place back, as when the chat went on: what was pointed at the fork points at the chat again, the chat gets Main chat's role back, and the fork goes unless something was said in it (then it stays, an ordinary chat), for a fork that had taken the place ("pointed") and one that hadn't yet ("forked") (OA-H27b). (2) Later marks are rewound to the mark that counts as `marksOf` decides (an undone merge's still counts when its Undo didn't take the chat back), keeping the first Undo's record of what it took back (OA-H15c). (3) Data controls Reset forgets what This iPhone's core read of each chat's place, and a place read before is used only while its newest entry is still in the chat.

Review round 3 of 4b-1 (2026-12-15), not run yet either: `replaced` and `chatReplaced` write their own stores (the schedules, the children's parent, the waiting messages) before "pointed" is saved, so a stop between them left the journal at "forked" with those already the fork's, and giving the place back handed them back only at "pointed". It now hands them back whatever the phase, as it points back the ledgers; with nothing to move, nothing changes. OA-H27b's "forked" case now stops after the real `replaced`, with the morning note's schedule in Main chat.

Review round 4 of 4b-1 (2026-12-15), not run yet either: a resumed Undo at a recorded "forked" or "pointed" used its fork without checking it was still there. With the fork gone (the person deleted it while the Undo waited, or a give-back stopped after deleting it, before that was recorded), removing the chat purged it, as nothing read its history any more. Under the hold, before pointing or removing, it now checks the fork is still there; if it isn't, it gives the chat its place back (the fork's own steps do nothing) and the chat stays, whole (OA-H27c).

Run, 2026-12-15 (4b-1 rebased onto main `48176906`, as `7026b59b..f18862ec`). Typecheck 47 errors, as on the base, none on 4b-1's lines. Fail-first, against `48176906`'s code with 4b-1's tests and fixtures kept (an APFS clone): OA-H1 and OA-H20 (the difference now lists chats), OA-H10 to OA-H16 with OA-H15b and OA-H15c, OA-H24 to OA-H28 with both OA-H27 cases, OA-H27b and OA-H27c, and OA-05 all fail, each at its own assertion. Some first failed before one: on a field the base doesn't send (a TypeError), in a helper that threw on a chat that isn't there, or waiting (OA-H27b waited for a fork the base never makes until it timed out); each now reaches its assertion. Running found three things, each fixed in the tests: the fixture model held any reply whose prompt had "Take your time" in it, and the prompt quotes other chats (recent chats), so a chat answered while Busy replied waited too (OA-H14's Late, OA-H27's Book it); it now looks only at the person's latest message. OA-H10 stopped listening before the Host sent the chat's change (sent 100 ms after it). With `OPENOX_COMBINE_DIFFERENCE` among the 17 gates, OE-H22's gate-off case found chat changes dated: 4b's gate dates them too, so that case turns it off as well. Results, with the default gates and with the 17: combine-difference 34 of 34, combine-pages 12 of 12, combine 39 of 39, combine-copy 4 of 4, offline-edits 25 of 25, phone-host 11 of 11, steer-run 35 of 35, send-while-working-page 9 of 9 (with the 17, SW-P1 fails as on the base with `OPENOX_STEER_RUN`), linux-host-workspace 388 of 388.

Screens, 2026-12-15, after the owner's review of OA-05's frames: the branch's line is drawn as the card's other lines (the same grey; OA-05 compares how each is drawn), with Open still beside it, and two lines are reworded: "“{title}” went on both here and on {device}, so the {kind}'s new messages are in a branch: “{branch}”." (「“{title}”在这里和{device}上都接着聊了，所以{kind}上的新消息放进了分支“{branch}”。」; `{kind}` is the device's kind, as From iPhone names it) and "“{title}” was deleted here but continued on {device}, so it's back." (「“{title}”在这里删掉了，但{device}上还在接着聊，所以又放回来了。」). combine-pages 12 of 12 with the default gates and with the 17.

Mutations, 2026-12-15 (`mutations-4b1.py`, on an APFS clone, with the 17 gates): 24 of 26 caught, each by its case: the try-hold (a busy chat, one gone on since the preview), the message tip, the part cut at `upTo`, `mark_missing`, the paged whole read, `chats=1`, `part_mismatch`, the reset (never counting, still counting after its merge's Undo, matched instead of whole), `rewind` and `taken ??=`, the branch's identity, the fork made again, a phase recorded before its work, the fork's existence check, giving back in every phase and when busy, Main chat's role both ways, the fields' clocks, receipt-once for `chat.append`, and the page's lines drawn alike. The two left are equivalent: the place cache's check that its newest entry is still in the chat, and Reset forgetting the places. A chat's number never comes again (after Reset, This iPhone's core numbered a new chat 11 where the one before was 7), a chat's entries are only ever added to, and every content operation forgets the places, so a cached place can't be stale; each guard backs the other up.

Slice 4b-2 (This iPhone's side of 4b) written on branch `device-chats-2` from 4b-1's `f18862ec`, 2026-12-15: the iPhone app in `iOS/Combine` (`CombineFlow.swift`, `CombineViews.swift`), behind `OX_COMBINE_DIFFERENCE`. The package is asked with `chats=1` only of a computer whose `difference` lists `chats`; each chat is fetched as the import's `parts` say (`after`, `upTo`, from its state, also on Continue); 409 `mark_missing` is a chat whose place the core lost, left out at once (never waited for as a busy chat) and named in the skip's `lost`. The choice counts the chats added, updated, branched and coming back; the preview says "n new messages in m chats" ("About …" when the computer estimated some, for chats brought before 4b), "1 chat" for one whose fields only changed, the branch note, and Comes back; Taken back and the lists name This iPhone's Main chat as the computer shows it. A Debug-only launch argument, `-OXMarkMissing <a chat's title or item>`, asks the core for that chat after entry 0, which no chat has, so the core itself answers `mark_missing` (OA-28). English and Chinese strings in `Shared/Localizable.xcstrings`. With the setting off, or a computer that doesn't list `chats`, the app asks and sends what build 24 did. Cases: OA-27 and OA-28 in the Simulator journey (`oa-journey-ios.ts`, parts 4 and 5). Not built or run yet: written while another agent's tests held the machine.

Run, 2026-12-15 (4b-2 rebased onto 4b-1's `c40e578d`; iPhone build 25): the iPhone app, Debug, with `OX_PHONE_HOST`, `OX_PHONE_FALLBACK` and `OX_COMBINE_DIFFERENCE`, on Simulator ox-1, recorded, against isolated Hosts on this tree with the scripted model. Part 4 in English light (OA-27, then OA-28's Continue after the combine stopped while sending the second chat's part, and the `-OXMarkMissing` switch): 49 of 49. Part 5 in Chinese dark (OA-27): 31 of 31. OA-24's app-off half, built without `OX_COMBINE_DIFFERENCE`, into a computer that lists `chats`: 17 of 17, each combine today's and whole. Found by the run: "n new messages" now keeps its number with its noun (a non-breaking space), as the sheet's other counts do. The journey's own checks counted a reply as one message (an exchange shows three: the person's and two of the agent's) and misread that space and one bold 的; each fixed in the journey. OA-29 (4c's, added to the same journey meanwhile) needs 4c's Host and wasn't counted.

Slice 4d (the away space kept, decision 0117) written on branch `away-kept` from 4b-2's `ce73f45d`, 2026-12-15. The computer (`apps/linux/src/vm/combine.ts`, under `OPENOX_COMBINE_DIFFERENCE`): an away import's receipt adds `items` (brought, already, left with why: `full`, `long`, `skipped`, `notSent`), kept with the import through Undo; what the preview found here is checked again at the commit, and what isn't here any more comes as a new item would (a skill, not sent, is left); a goal or to-do found here whose notes differ gets the device's new lines added (a `goal.update` or `todo.update` entry Undo takes back) and counts as brought, or is left past the notes' limit; a to-do left keeps its reminder with the phone. The away core (`combine-package.ts`, `phone.ts`, with the gate): `POST /api/combine/package/memory` removes the lines of the sources it's given, whole, at the memory's revision; a to-do kept after its chat was tidied away reminds with its own page (`#/todos/{id}`). The iPhone app (`iOS/Away`, `HostRecord`, `WorkspaceView`, behind `OX_COMBINE_DIFFERENCE` with `OX_PHONE_FALLBACK`): the job keeps what the package held (each item's source and version) from before staging, phase `sending`; while a receipt isn't in hand the away chat takes nothing new and messages wait for the computer; with the receipt (`tidying`), the chat, memory lines (by source, through the route), goals, to-dos and skills that came back brought or already leave the space, each version-checked, gone counting as done and a conflict staying, each answer kept as it comes; then the reminders of left to-dos are released, and the time away ends (chat, since, waiting, importing cleared), the space emptied with nothing left, else kept with its core closed. A relaunch, the computer going away again, and a message, the away chat or a reminder's tap all wait for a tidying first. A computer without `items`, an import begun by an older build, or the setting off: emptied as 0085. Debug builds only: `-OXAwayStop commit|tidying|halfway` (the app ends there) and `-OXAwayTidyPause <seconds>` (OA-23). Cases: OA-H30 (`combine-difference.test.ts`, two cases); OA-22, OA-23 and OA-24 in the Simulator journey (`away-journey-ios.ts`, parts 3 to 5; the relay gains `mute`, for build 24's lost answer). Not built or run yet: written code only, as asked, while 4b-1 is tested elsewhere.

Review round 1 of 4d (2026-12-15), code only, not built or run: (1) a to-do left as too long (found on the computer, the notes too long to combine) had its held reminder given back on the phone, so it went off there and on the computer, whose matching to-do reminds: the app now keeps each left item's reason and gives back only the reminders of to-dos left for a full store; one left as too long stays held, and the next return holds it again (marking it taken on the computer instead would make it `moved` and drop it from later packages). OA-H30 and OA-22 gain such a to-do. (2) OA-H30 used `combine` without importing it. (3) A Remind me instead reminder still opened its check (`#/reminder/…`) once its chat was tidied away; it opens the to-do then. (4) The away page now closes, and the space's versions are read, before the package: an edit made while it's read leaves the item newer than its version, so the tidying's version check keeps it; a version that can't be read leaves its item in the space rather than holding the return.

Run, 2026-12-15 (4d rebased onto 4b-1 and 4b-2 final, `8865095d`, as `b90d7f0f` and `4836f4bf`; iPhone build 25). Typecheck 47 errors, as on the base, none on 4d's lines. Fail-first, against `8865095d`'s code with 4d's tests kept (an APFS clone): both OA-H30 cases fail, each at its own assertion (the receipt has no `items`; the memory route isn't there). Results, with the default gates and with the 17: combine-difference 36 of 36, combine 39 of 39, combine-copy 4 of 4, combine-pages 12 of 12, phone-host 11 of 11, phone-pages 12 of 12, linux-host-workspace 388 of 388 (phone-pages with the 17 twice died on a Playwright error, "Object with guid response@… was not bound in the connection", in other cases each time, 9 and then 11 of 12, and then passed whole). The iPhone app, Debug, with `OX_PHONE_HOST`, `OX_PHONE_FALLBACK` and `OX_COMBINE_DIFFERENCE`, the same build without `OX_COMBINE_DIFFERENCE`, and build 24 (`48176906`), on Simulator ox-1, recorded, against isolated Hosts on this tree with the scripted model: part 3 (OA-22) in English light 32 of 32; part 4 (OA-23) in English light 41 of 41; part 5 (OA-24) in English light 49 of 49; part 4 in Chinese dark 40 of 41, its one failure the journey reading the to-do's page before it showed (its frame shows it), that step then 16 of 16. The Mac app builds (Debug), as `HostRecord` and `WorkspaceView` are shared. Found by running: the first build refused the tidying's overlapping access to the job (it's now copied, changed and written back). The rest were the journey's: two helpers made with `const` weren't defined yet when part 3's steps ran; the Simulator's Keychain kept an earlier journey's key, so a model was there already (the journey empties it first now); iOS asks for notifications in the Simulator's language (English), whatever the app's; each removal was counted over the whole journey, though the memory line is said again in each step (counted since the step's stop now); opened again while the Mac can't be reached, the app shows its copy at a new chat, where a message can't wait (0105: "Start new chats when your Mac is back"), so the frozen step checks that nothing written goes to the away space; and a reminder asked in a time away's first message has no "Done." to wait for (it's asked second now). Seen in the frames: the away space's to-do page, which a left to-do's reminder now opens, ends with the to-do page's "This Host handles reminders without a model…", as This iPhone's own to-do page does.

Mutations, 2026-12-15 (`mutations-4d.py`, 20, on an APFS clone): the computer's and the away core's 16 against OA-H30 with the 17 gates; the app's 4 each built into the clone and checked by the Simulator journey as far as the step that shows it. 18 were caught at first, each at its own check (the notes past their limit break the commit with a 400). Two survived: a left to-do's reminder opening its tidied-away chat (no case read the reminder list), and the app deleting a goal or to-do whatever its version (nothing in the journey changes an item while the package is read, so part 3 passed whole, 32 of 32). OA-H30 gains a case for the first: the reminder list as an away core gives it, a to-do's and a Remind me instead's opening the to-do once the chat is gone, and as today with the chat, on This iPhone's core and without the gate; it fails on the base's code at its own assertion, and catches the mutation. For the second, a Debug build's `-OXAwayEditWhileRead <a to-do's title>` changes that to-do's notes after the space's versions are read and before its package, and OA-23 gains the step: the changed to-do stays in the space while the chat goes, the space is kept, and the computer has the to-do as changed (15 of 15 on its own; with the mutation the to-do goes, and the space with it). Then 20 of 20 caught. OA-H30 3 of 3 with the default gates and the 17; part 4 in English light with the new step: 47 of 47 (the to-dos left earlier come and go, the changed one stays).

Footnote, 2026-12-15 (4d puts the away space's to-do page in front of people): on a phone's core, This iPhone's own and the away spaces' (the core's phone mode, as `phone.ts` has it, which the page reads as `features.phone`), the to-do pages end with "Reminders go off on this iPhone, even with this page closed." (「提醒会在这台 iPhone 上响起，关掉这个页面也一样。」) instead of the Host-awake sentence; pages a computer serves keep it. Phone pages WR-29 checks it in English and Chinese, and the gate-off case checks a computer's, each with the default gates and the 17. The iPhone app (Debug, the same settings) on Simulator ox-1: the away space's to-do page in Chinese dark (part 4's reminder step, which now checks the footnote: 17 of 17) and This iPhone's own in English light (the journey's part 6: a to-do of This iPhone's with no chat, made with the app closed, whose reminder opens its page: 6 of 6). The to-do form's warning for a time already past follows it: on a phone's core, "Past due: the reminder goes off once on this iPhone when it processes this task." (「这个时间已过，这台 iPhone 处理此事项时会响起一次提醒。」), and a computer's keeps "the Host will queue one reminder"; WR-29 and the gate-off case check both (2 of 2 with the default gates and the 17).

Agent panel on a phone core, 2026-12-15 (from before this batch: build 24 from `48176906` shows it the same): This iPhone's agent panel said "That didn't work" instead of its list, since a phone's core answers `/api/watches` with `{ available: false }` (decision 0082: watches need a computer) and the list (`renderActivity`, `muse.ts`) took that as invalid. It now means no watches; a computer's answers are read as before. A phone-pages case checks This iPhone's panel in English and Chinese (it fails on the old code at its own assertion); the computer's panel cases (J08, SJ-01/02/03 and WR-05/06) pass unchanged, each with the default gates and the 17. The iPhone app on Simulator ox-1, English light, with the scripted model: the panel's list, with no error (the journey's part 6, its `panel` step: 4 of 4).

Slice 4c (skills and the agent's question by difference, the computer, the pages and This iPhone's lines) written on branch `device-skills` from 4b-1 and 4b-2 (`ce73f45d`), 2026-12-15, as the plan's "4c in detail": per kind, both sides agree: `GET /api/combine` lists `skills` and `identity` too; the app asks its core with `merges=` (the kinds both know) only of a computer that lists either, and the manifest carries it (`combine-format.ts`, `combine-package.ts`); without `merges`, chats by their marks (4b) and skills and the agent as before. The Host in `apps/linux/src/vm/combine.ts` and the new `combine-skills.ts`: a skill's mark (`skill:{name}`: the skill here, the device's fingerprint, here's after the merge), its ancestor for a skill brought before 4c from that import's ledger; the plan's table (update; a copy as `{name}-from-{device}`, the mark moving to it, for one changed here too, bundled or a repository's, or edited after the preview; deleted here, listed; taken back, listed); the update as a Profile operation with phases `saved` and `written` in the journal (`recorded` the ledger), its files from before kept as Profile content at `combine/before/{import}/{name}/` until its Undo or Undo's 7 days, the full fingerprint checked under the skills' lock and the files replaced in one batch of the Profile's documents, a skill in use waited for up to the commit's limit (`OPENOX_COMBINE_SKILL_WAIT`, 60 s), then a copy; `learned.json` and the on/off state this computer's; Undo under the lock, keeping both, left to a later import that found the version (which takes over its files from before), recorded with 4a's `took`. The agent: each part's mark (`agent:name`, `agent:soul`, `agent:description`) at every merge by difference, through 4a's quiet import when nothing else changed; only a part changed since is asked about (`agent.changed`), and the parts travel as a mask (`agentParts`) through the plan, the commit's entry and Undo, which records what it restored. The Profile (`packages/agent/src/adapters/linux/profile.ts`): `skillsLock`, `useSkill` and `skillInUse` (a run's skill steps read, by the filesystem tool, `ox.skill.run`, an invoked skill or an attached learned one, until the run ends), `replaceDocuments`; the Skills editor, deleting, the agent's own skill writes and learning (`history-skills.ts`) take the same lock. The pages (`apps/linux/web/combine.ts`): "Updated 1 skill.", the Undo dialog's "Comes back as it was" (the earlier steps of a skill; a skill in use stays, "in use right now") and Data controls' "1 skill updated", English and Chinese. The iPhone app (`CombineFlow.swift`, `CombineViews.swift`, `Shared/Localizable.xcstrings`, behind `OX_COMBINE_DIFFERENCE`): `merges`; Will be updated counts skills; the note for a skill that changed on the computer too; the agent's question only about the parts changed on This iPhone (the name alone, or the parts by name), with its footer. Cases: OA-H17 (detailed, in five tests) and OA-H29 in `combine-difference.test.ts`; OA-06 in `combine-pages.test.ts`; OA-29 in the Simulator journey (`oa-journey-ios.ts`, parts 4 and 5, with `OX_ROOT` on 4c's code). Not run, built or typechecked yet: written as code only, each case meant to fail on 4b's code.

Review round 1 of 4c (2026-12-15), code only, not run: (1) the commit no longer waits for a skill in use (`OPENOX_COMBINE_SKILL_WAIT` removed): found in use before its files from before are kept, or taken up by a run as the update writes (`replaceDocuments`' check), it's left as it is at once and listed (`inUse:` in what was left out; the card's Not moved, "Changes to 1 skill, because it's in use right now: they come with the next combine"), which also means the merge isn't nothing new, so This iPhone doesn't say Nothing new after a preview that promised an update; the next merge plans it again (a marked skill keeps its mark; one brought before 4c gets a mark where that merge left it, so a trimmed import record can't lose it). (2) An update that ends without writing clears its journal and saves before deleting its files from before (expire deletes what a restart leaves over), and one resumed at `saved` whose files from before are gone keeps them again while the skill is still as it was. (3) The Undo checks for a run using the skill when it plans, so the dialog lists the skill under Stays as "in use right now" (the heading then leaves the reason to each line); the files from before of a skill it couldn't put back (in use, changed or deleted here since) are kept for good (`rollback.images`, which expire keeps, with their import); and the toast says a skill in use stayed ("Undone. 1 skill in use right now wasn't changed back."), also when it was taken up after the dialog. (4) Every change the agent makes whose path, or where it moves or copies from or to, is in the person's skills (removing included) takes the skills' lock, from the look at a SKILL.md before to the check after, and so do `ox_evidence_skill`'s three writes. (5) OA-H17's in-use case is rewritten for all of this, and learning's write is checked through its own writer: a run with the learned skill attached ends while the update's write is held, so `after()` counts the use, which waits for the lock.

Review round 2 of 4c (2026-12-15), code only, not run: the files from before of a skill an Undo couldn't put back are kept only until the import's 7 days end (expire keeps `rollback.images` while `undoUntil` is to come, and prunes those imports as any other), and OA-H17's in-use case now ends with them gone once those days are over. When nothing goes because a skill is in use, the Undo dialog says "Nothing." (「没有。」) rather than that everything changed since.

Run, 2026-12-15 (4c rebased onto kept-writes' `40fad458`: 4b-1, 4b-2, 4d and 2d-3 final; iPhone build 25). The rebase kept both sides: 4d's memory route beside 4c's `merges` in the package, 4d's `items` beside 4c's skills in the receipt and the commit's log line, OA-H30 and 4c's cases in the tests, and the strings merged by the repository's driver (408, then 413). Typecheck 47 errors, as on the base, none on 4c's lines. Fail-first, against `40fad458`'s code with 4c's tests and fixtures (an APFS clone): OA-H17's six cases, OA-H29 and OA-06 each fail at its own assertion (no skill to update in the preview; the copy not counted as changed on both sides; the receipt of a skill in use; no update planned beside learning's write; the stopped commit; the other device's preview; no `merges` in the package; no skill on the card). The lock case, added while running, needs the skills' lock the base doesn't have. Results, with the default gates and with the 18 (the 17 and `OPENOX_KEPT_WRITES`): combine-difference 45 of 45, combine 39 of 39, combine-copy 4 of 4, combine-pages 13 of 13, phone-host 11 of 11, phone-pages 13 of 13, linux-host-workspace 388 of 388 (with the default gates once 387, RB-05's follow-ups failing, which then passed alone and with RB-05b; it doesn't touch skills), and the skills' own suites: computer-use 81 of 81, linux-host-history-skills 6 of 6, linux-host-learned-skills 3 of 3. OA-06's card, its Undo dialogs (the earlier steps, and the skill in use) and Data controls were looked at in both looks. The iPhone app, Debug, with `OX_PHONE_HOST`, `OX_PHONE_FALLBACK` and `OX_COMBINE_DIFFERENCE`, on Simulator ox-1, recorded, against isolated Hosts on this tree with the scripted model: part 4 in English light (OA-27, then OA-29; OA-28's steps, 4b-2's, left out) 46 of 46; part 5 in Chinese dark (OA-27, then OA-29) 46 of 46. Its first run was 37 of 39: OCR read the row 「用 iPhone 上的」 as 「用iPhone上」, and the next step failed from there (the journey now looks for the row's start). Seen in the frames: "Will be updated: 1 skill" (「将更新 1 个技能」), the question about the name alone with "Only what you changed on this iPhone comes…", and the note that the iPhone's version comes as “trip-planner-from-iphone”. Found by running, all in the tests: the fixture took the kinds from 4c's own code and the case walked the Profile with 4c's helper, so on the base they couldn't load (the fixture lists the app's kinds, the case reads the Profile's files); a computer that lists neither skills nor the agent is sent no `merges`, as the app sends it; the in-use case's `/skill` message carried a `requestId`, which makes it a message submission, which can't carry a skill (400), so it goes as the composer sends it; the learning case checks the update is planned before anything else; and the fixture's model can run a script with the code tool (`run:`), for a new lock case: the agent's move out of a skill's folder, its removal, and a learned skill's evidence (its three files) wait while an update holds the lock. OA-06 now also opens the Undo dialog while a run uses the skill. In Chinese, 4c's four strings put a space either side of the computer's name, as the owner asked of 4b-2's (`8865095d`).

Mutations, 2026-12-15 (`mutations-4c.py`, 32, on an APFS clone, with the 18 gates), each undoing one guard: per kind (skills or the agent by difference without `merges`; the core leaving them out of the package); a skill not this Profile's updated; the ancestor of one brought before 4c; the full fingerprint under the lock, for the update and for its Undo; in use (the commit waiting, written over at `replaceDocuments`' check, not listed, counted as nothing, marked as if updated, one brought before 4c left without a mark, the Undo's list not seeing it); the files from before (written again on a replay, not written again when gone on a resume, kept past the import's 7 days, one an Undo couldn't put back kept for good, or dropped); the phases (a write before a restart not recognised); learned.json (the device's coming, or removed) and the on/off state; the sharing hand-over; the agent (the part mask ignored at the commit, changed parts not marked again, no quiet merge for its marks, Undo not recording the parts); and the locks (an `rm` or a move in a skill's folder, the evidence save, learning's use count). 27 were caught at first, each by its case. Five survived, and each is now caught by a new check at its own assertion: the ancestor (one brought before 4c, edited here, then changed on the device: added as a copy, the edit kept); the Undo's full fingerprint, and its files from before dropped when it couldn't put them back (an Undo waiting for the lock while a resource is written into the skill: the skill stays, listed as edited, its files kept); a cancelled commit's files from before past its 7 days (a commit stopped after `saved`, the skill edited, then cancelled: the files kept, then gone once those days end; without the check for finished imports, the journal's update kept them for good); and the agent's quiet merge (renamed alike on both sides: a merge that says nothing marks the name, so a later rename here isn't asked about). With them, combine-difference is 46 of 46 with the default gates and with the 18, and the typecheck is as before.

## Kept Space pages packet CF (decision 0107, 0105 step 2, slice 2d-1; gate `OPENOX_KEPT_PAGES`, default off, needs `OPENOX_FULL_COPY`)

With the gate, a full copy keeps each Space page as the Host frames it for a device to keep (`/api/files/frame?…&kept=1`: no opening, so nothing kept can act as the page), sealed in parts and padded like 2c's files (in their cap, up to 2 MB where the device doesn't fill), with its policy, the bridge's version (`x-openox-bridge` and the settings' `pageBridge`: a hash of the prologue and the frame policy made at the Host's start; a page kept with another is read again when shown and by filling) and its Space's mark (up to 256 KB; a globe otherwise); the slots its page reads without a card (`readable`, listed with the Space under the gate), read through the owner's route, read again when their data file is written (a change naming each Space granted it) or a permission that decides them changes (a library change) and dropped at once when no longer listed; and the page's own answers to `ox.space.source.read`, by their arguments (the 20 latest per page). Without the Host, a browser that keeps everything hands the kept page to its service worker under a one-time `/kept/frame/<token>` address (the worker holds one copy of a page for all the frames it's handed for, each token until its frame asks or 60 s pass, within a size bound) and frames that address without the `sandbox` attribute (the kept policy sandboxes it, with an opaque origin), with a line above it; its slot and source reads are answered from the copy, everything else with `needs_host`. In the apps (2d-2; iPhone build 24, Mac build 27) the Space's tile has Open, which hands the app's own viewer (`openoxNativeKept`) the page as kept, in parts of 4 MB, with the policy kept with it, the slots it reads and its source answers, and the viewer's words; nothing of it is written to the app's storage. The viewer is a `WKWebView` of its own (a non-persistent store; `openox-kept:` answering its one address with an `HTTPURLResponse` carrying the kept policy, refused unless it sandboxes the page without its origin; a content rule list blocking `http(s)` and `ws(s)` loads but a new window's, which the delegate never loads; delegates admitting that address once, then only the page's own fragments and history, refusing every other navigation, window and download, and opening a link the person taps outside the app; the page's `oxKept` calls answered by reply, whatever fragment its own history gave its address), full screen on the iPhone and a sheet on the Mac, with Done, the Space's name, the line and, once the Host is back, Show live. Only a page kept with the bridge the Host last named opens there; the copy wiped closes it. An app from before its viewer shows the tile with "Available when your Mac is back". Host: `apps/linux/src/file-page.ts`, `api.ts`, `server.ts`, `vm/library.ts`, `change-log.ts`; pages: `apps/linux/web/offline-copy.ts`, `kept-pages.ts`, `file-viewer.ts`, `library.ts`, `push-worker.js`, `notifications.ts`, `app.ts`. Cases CF-33 in the change-feed suite, CF-34 to CF-40, CF-34b and CF-44 in the app-shell suite; 2d-2's page side, CF-41a and CF-41b (the apps' bridge a stand-in), in the app-shell suite; CF-41 to CF-43 in the iPhone app on Simulator ox-1 and the Mac QA app (native: `apps/native/Shared/KeptViewer.swift`).

| ID | Setup and user actions | Required result and invariant |
| --- | --- | --- |
| CF-33 | The gate off, then on: `/kept/frame/x`, `/kept/other`, `/kept/frame/x.html` and `/kept/`; `GET /api/spaces/{id}` for a Space with one slot granted and one whose data file is gone, with its page's reads (the Space's bridge, Space data reads) allowed, asking or blocked, another Space whose bridge asks, and a second Space on the same page; a data write from its page (its data file granted to another Space too, with its own page) and a file written; the frame, live and `kept=1`; permission changes (the Space's bridge, Space data reads, the default, the `ox` source, another action) | Off: the workspace's page at `/kept/`, no `readable`, no `keptPages` feature or `pageBridge`, no bridge header or top-level mode, the write's change `{ type: "library" }`, no library change for a permission. On: the fixed page under the frame policy at every `/kept/` address; `readable` only the granted slot, and only while both reads are allowed and the page is one Space's; the write's changes name the Space and the other Space granted its data file (`library:<id>` for each in `/api/changes`), the file's doesn't; every frame says `x-openox-bridge`, the settings' `pageBridge` (a 64-hex hash), and has the top-level mode (`oxKept`); the `kept=1` frame has no opening (`source:null`); the bridge's change names the Space, the data reads', the default's and the source's are plain library changes, another action's none |
| CF-34 | Both gates; a browser that keeps everything (1280; Chromium, then `OX_ENGINE=webkit`), a Space whose page reads its slot, shown once with the Host, and a chat showing it | The Host away: the Space, the chat and the viewer run the page from the copy with the slot as last read and "Kept on this device · updated … · Changes need your Mac"; its frame has no `sandbox` attribute and a `/kept/frame/` address; inside, `origin` "null", storage blocked, a fetch fails and nothing reaches the network; a write and a proof get `needs_host`; the chat's height is the live one; Escape in the page closes the viewer |
| CF-34b | As CF-34; a chat showing ten kept pages (nine Spaces', the first twice), shown once with the Host; the worker handed ten pages (nine, then the first again) before any is asked for | Each of the ten held and answered once with its own page (then the fixed page); away, the chat runs all ten from the copy with their slots as last read, none as its tile |
| CF-35 | As CF-34, the kept page shown and used, in its Space and then in a chat | The Host back, in each: "Your Mac is back" with Show live; the page isn't swapped by itself (what was done in it stays; the Space isn't drawn again, the chat's part holding it isn't replaced); Show live shows the live frame from the Host, sandboxed, and the line goes |
| CF-36 | As CF-34 (a computer's browser fills): a Space shown, one never shown, one whose bridge asks, one (its own page) granted the shown one's data file; then its slot written on another device, the shown Space's bridge and Space data reads set to ask and back, kept pages seeded with another bridge version, and the shown Space's page changed on the Host | Filling keeps the never-shown Space's page and readable slot (and the other Spaces in the sidebar and tabs); the asking Space's page is kept, its slot isn't; the slot written elsewhere: only that slot and the other Space's on the same data file read again, no page; a permission set to ask: the slots it decides leave the copy (only that Space's for its bridge, every one for data reads), and come back when allowed again; a stale bridge: the shown page read again when shown, the other by filling after a reload, no other page; the page changed on the Host: read again in the background, no other page, and its slot leaves the copy (its grant was for the page before); away, the never-shown Space runs from the copy, the one sharing the data file shows it as written elsewhere, the asking slot's read gets `needs_host`, the shown one shows as changed, its slot's read needing the Host |
| CF-37 | As CF-34; a phone's browser (390, touch) with a page of 3 MB as framed (its picture inlined); a browser that said no; a reset with the page still open on the Host, as are pages other browsers left there | Nothing of the page or its data in the clear in storage; all gone after Clear (a kept page shown away, Data controls over it, leaves the screen at once, the Space saying when it will be available), the gate off (the full copy stays), signing out, a revoked device, 30 days without the Host and a reset; the phone's browser doesn't keep the 3 MB page or its slot; the browser that said no keeps nothing; each says "Available when your Mac is back" |
| CF-38 | As CF-34, the Space with a mark; the iPhone app (native stub); the worker handed pages directly; kept policies without `sandbox` and with `allow-same-origin` (seeded); the worker unregistered before opening | The app keeps the page and its mark but shows the Space's tile (the mark as kept, the name, "Available when your Mac is back"), no frame without the attribute; the worker answers a held page once, then its fixed page; its fixed page for each unsafe policy and an unknown token; a seeded unsafe policy and a missing worker: the tile, and no frame without the attribute |
| CF-39 | As CF-34; the Library's Spaces in a browser and the iPhone app, one shown, and two shown with marks (one small, one over 256 KB) | Away: every preview is a tile with its mark (the small one as kept, from memory; a globe for the large one and without a kept page) and name, and "Kept on this device/iPhone · updated …" for a kept page or "Available when your Mac is back"; no preview frame; the previews come back with the Host |
| CF-40 | `OPENOX_KEPT_PAGES` off with the full copy on; the full copy off (`OPENOX_KEPT_PAGES` on) | As before: no `keptPages` feature or `readable`, the workspace's page at `/kept/`; nothing of a page kept; away, the Space's frame waits for the Host; every frame has the `sandbox` attribute; no tile or line; nothing asks for a `/kept/` address |
| CF-44 | 2d-1: as CF-36 (a computer's browser fills), the fixture's Spaces hidden so filling reads in only this case's: a Space filled in, never shown; two Markdown files opened; the Space shown, its page kept with another bridge version (seeded); a files cap (`ox.offlineCopy.limits`) with room for those and one more page; then a Space with a mark filled in, and after it another granted its data file; that data written twice on another device; then the Space with the mark shown | The filled page is kept as never opened (`opened` 0); shown, it's read again and opened as it's kept again; the Space with a mark: its page kept, never opened, its picture left out for room (`room`, 0 bytes); of the two pages filling read in, with room for one, the one read in last drops itself, the first and the files staying; each write reads both Spaces again in the background, and neither page is read in again (no `kept=1` frame); shown, the picture is read and kept, and the file opened least recently goes |
| CF-45 | 2d-3 (Host): the gate off, then on; `space.write` changes to `/api/changes/apply` for a Space whose slot is granted `readWrite` (another Space, with its own page, granted the same data file): both rules allowed; Space data writes asking, then the Space's bridge (answered with the Host's digest; another change carrying it, with other data or this one's as another change; this one with another); a Block on each; the slot written at the computer since; Space data writes asking and the slot written since (Allow, then Use this change); a rule changed from Allow to Ask between the checks and the write, and, as the decisions are recorded, Space data writes to Ask and the bridge to Block; made for a grant made read-only, a grant on another file with the same bytes, a changed page, a Space gone; a write that can't be verified (written, then the disk fails); a change taken, its answer lost, the Host restarted and the slot written again | Off: `refused` as any change the Host doesn't take, no `keptWrites` feature, no `writable` with the Space. On: `writable` lists the slot (none while Space data writes are blocked); written once, sent again the same answer; its changes name the Space and the one sharing the file; asking: `asks` (`permission`, a 64-hex digest), another change or digest asks again, the digest's own change is written and no rule is stored, and Approval history has the owner's decisions (Space data writes approved; with the bridge asking, Space data writes allowed by the rule and the bridge approved, as a service action); the Allow carried through Use this change, written without asking again; the rule changed before the write: asked about, nothing written, then written once allowed; changed as the decisions are recorded: nothing recorded or written, asked about or refused; a Block: `refused` (`blocked`), nothing written; changed since: `asks` (`changed`, the revision now and the slot as it is), sent again on that revision, written; each provenance change: `gone`, nothing written; unverified: 503, then written once; after the restart its receipt answers `applied`, with the slot as written since, not a conflict |
| CF-46 | 2d-3: both gates and `OPENOX_OFFLINE_EDITS`; a browser that keeps everything (1280; Chromium, then `OX_ENGINE=webkit`), two tabs on a kept Space page that saves its slot (Space data writes allowed); the Host away: two saves in one tab, its last request again, and again with other notes; a save in the other tab on the revision it read; that tab reloaded; the Host back; a read right after; a save; a reload | The saves answered in the Host's shape (`inputApplied`, `historical`, `snapshot`) with `pending` and `pending:` revisions, the repeated request the same (`historical`), with other notes and the other tab's save the Host's `conflict`; one `space.write` waits, on the first revision read, its data the last saved; the reads show it; "Kept on this device · 1 change waits for your Mac" and the pill's count, across the reload; back: "Your Mac is back", sent once on that base, the slot kept in the copy before the change goes, the read right after shows it (not pending), the save gets `needs_host`, and after a reload the page shows the new data |
| CF-47 | 2d-3: as CF-46, a phone's browser at 390 in English light, then a browser at 1280 in Chinese dark; the slot written at the computer meanwhile (twice, Keep my Mac's tapped with the Mac away again); Space data writes asking (twice), then asking with the slot written meanwhile; a change taken with its answer lost and the Host gone again, a save on that slot, a reload, the slot written at the computer again, the Host back; then `OPENOX_KEPT_WRITES` off | The changed-since question at the Space ("“CF-47 planner” changed on your Mac since. Use this change, or keep your Mac's?"): Use this change writes it on the Mac's revision, Keep my Mac's drops it and keeps the slot as the Mac had it, without counting as reaching it (the copy's `reached` stays before the tap); the permission question (zh): Allow writes that change, the next asks again, Don't drops it; Allow then Use this change writes it, asking nothing more; while the sent change waits, a save on that slot gets `needs_host` ("An earlier change to this waits for your Mac", in Chinese), across the reload; back, its receipt settles it with the Mac's data, asking nothing; the gate off: `needs_host` as before, nothing waits, the 2d-1 line, no place for the questions |
| CF-48 | 2d-3: the iPhone app at 390, its bridge a stand-in with the viewer (as CF-41a), Space data writes asking (the default); the Host away: Open; the viewer's page's read, save and read again through `openoxKeptCall` (and a call with another viewer's id); the Host back with the viewer open; a save then; Show live | The page that opened the viewer answers them (the read after the save sees it, `pending`); another viewer's call isn't answered (null); the viewer is told "Kept on this iPhone · 1 change waits for your Mac"; the Host back: the viewer is told, nothing is sent, a save gets `needs_host`; after Show live the change goes and "Let “CF-48 planner” save the change you made while your Mac was away?" shows at the Space |
| CF-49 | 2d-3, native: the iPhone app (build 25, Simulator ox-1, recorded, English light and Chinese dark) and an isolated Host with the stack's gates, `OPENOX_KEPT_PAGES` and `OPENOX_KEPT_WRITES` (`cf49-host-server.ts`, `cf49-journey-ios.ts`); the Space "CF-49 trip planner" shown once live; the app started cold with the computer away; Open; a save and a read in the viewer; the slot written at the computer; the computer back with the viewer open; Show live; then Space data writes set to ask, and the same again | As CF-48 and CF-47, in the app: the viewer's read sees the save (`PENDING true`), both answered by the workspace's page (the app's log), and its line says 1 change waits; nothing reaches the computer while the viewer is open; Show live: the live workspace asks "changed on your Mac since", and Use this change saves it there; then the permission question, and Allow saves it |
| CF-41a | 2d-2: the iPhone app (390) and the Mac app (1280), their bridge a stand-in with the viewer (`keptViewer`), and one without it (before build 24); a Space whose page of over 4 MB as kept (its picture inlined) reads its slot, with a mark, shown once with the Host, and a chat showing it | Away, the Space is its tile: the mark, the name, "Kept on this iPhone/Mac · updated …" and Open, and nothing runs in the app's own page; Open hands the viewer the page as kept (in two parts of 4 MB at most, joined the same as kept), the policy kept with it, the slot as last read, no source answers, and its words (Done, Show live, the line, "Your Mac is back", the needs-host words, the startup error); Done leaves the tile; the chat and the file viewer offer the same; without the viewer, "Available when your Mac is back" and no Open |
| CF-41b | 2d-2: as CF-41a (the iPhone app), the viewer open; then a page kept with another bridge version and a kept policy without `sandbox` (seeded) | The Host back: the viewer is told, and the Space behind goes live; Show live leaves the live page without loading it again; away again and back while open: told each time; the copy cleared while open: the viewer is closed; kept again (the Host's settings not read again since), Open offered again; a page the app refuses, the stale bridge and the unsafe policy: "Available when your Mac is back", no Open, nothing handed over |
| CF-41 | 2d-2, native: the iPhone app (build 24, Simulator ox-1, recorded) and the Mac QA app (build 27, `com.openox.agent.qa`); an isolated Host with the stack's 16 gates and `OPENOX_KEPT_PAGES`; the Space "CF-41 probe" (an inline script reading its slot; a link, a mail link, a form post, a fetch and an image from a loopback listener, a preconnect to it, a navigation away and to another kept address, a window, a download with the page's guard stepped around, `window.close()`; a `#` link, and a read after the page's own `history.replaceState`) | Shown once live; the computer away: the tile with Open; the viewer runs the page with its slot as last read, `origin` "null", storage blocked, a fetch and an image failing and an answer leaving no tap; a write and a proof get `needs_host`; the form's sending is tried and goes nowhere, as do the window, the download and the navigations, the listener seeing no connection; the `#` link changes the page's fragment with nothing refused, and the read after `replaceState` still answers; a tapped link (a person's tap) opens in Safari (its user agent), not the app (iPhone); Done and `window.close()` close the viewer; the computer back: "Your Mac is back" with Show live, which closes it on the live page; a page under a policy without `sandbox`, asked of the app directly, is refused (Mac) |
| CF-42 | 2d-2, native: as CF-41 in the Mac QA app (`OX_GUARDS=1`, which passes whole unmutated) | Each guard mutated away in turn (`cf42-mutations.ts`): refusing navigations (the action and the main frame's response together), windows and downloads; the rule list; the policy check; allowing the page's own fragments; answering the page's document whatever its fragment; answering by reply rather than `evaluateJavaScript`: its own check fails for each |
| CF-43 | 2d-2, native: the iPhone app on Simulator ox-1, recorded, English light and Chinese dark | CF-41 from the Space list to Show live, recorded and reviewed frame by frame |

Slice 2d-3 written on branch `kept-writes` from `ce73f45d`, 2026-12-15, behind `OPENOX_KEPT_WRITES` (default off; needs `OPENOX_KEPT_PAGES` and `OPENOX_OFFLINE_EDITS`; the settings say `keptWrites`, and a Space's read lists the slots its kept page's saves may wait on, `writable`). While the Host can't be reached, a kept page's save on such a slot waits in step 3's outbox as one `space.write` change per Space and slot (the data last saved, `base`, the page's request ids, and what it was made for: the page's entry hash, the grant and the data file), checked as the Host checks a save with local tokens (`pending:{entry}:{n}`) and answered in the Host's shape with `pending`; the page's reads show it; once it may have gone it's frozen until settled. The Host takes it in order: its receipt in the data file, its provenance (`gone`), both rules (`refused`, or `asks` with a digest the device's Allow sends back for that change only, not bound to its base, so the person's Use this change keeps it), checked again under the data file's lock right before it's written, with the decisions recorded in Approval history in the same step (nothing recorded when a rule refuses it), changed since (`asks` with the revision now), then written once; the device keeps the Host's snapshot before the change goes. The questions show above the Space's page. In the apps (iPhone build 25, Mac build 28), the viewer's page's data reads and saves go to the workspace's page that opened it (`openoxKeptCall`), which tells the viewer its line (`openoxNativeKept` `line`); nothing is sent while it's open. Host: `apps/linux/src/vm/offline-edits.ts`, `vm/library.ts`, `config.ts`, `api.ts`, `packages/agent/src/adapters/linux/profile.ts`, `space-data.ts`; pages: `apps/linux/web/offline-edits.ts`, `kept-pages.ts`, `offline-copy.ts`, `file-viewer.ts`, `library.ts`, `app.ts`, `settings.ts`, `client.ts`, `i18n.ts`, `styles.css`; native: `apps/native/Shared/KeptViewer.swift`, `WorkspaceWebView.swift`, the Mac's `DebugAutomation.swift`. Cases: CF-45 in the change-feed suite; CF-46 to CF-48 in the app-shell suite (CF-48 with the apps' bridge a stand-in); CF-49 in the iPhone app on Simulator ox-1 (`cf49-journey-ios.ts`, its Host `cf49-host-server.ts`). Run 2026-12-15 on away-kept's `509aa339` (4b-1, 4b-2 and 4d final; the rebase had no conflicts): typecheck 47, the base's set, none on 2d-3's lines. Fail-first in an APFS clone with `509aa339`'s code and these tests: CF-45 fails at the settings' `keptWrites`, CF-46 at the first save's shape, CF-47 at the first save (`needs_host`, not pending), CF-48 at the viewer's read through the page. Each file whole, with the default gates and then the 17 plus `OPENOX_KEPT_WRITES` (18): change-feed 13/13 and 13/13, app-shell's CF cases 64/64 and 64/64, offline-edits 25/25 and 25/25, chat-approval 20/20 and 20/20, linux-host-services 90/90 and 90/90, linux-host-space-journey 10/10 and 10/10, linux-host-workspace 388/388 and 388/388; CF-46 in WebKit 1/1. The runs found: the page's save compared the revision with the page's own last read of the slot, while the kept page reads the copy, so after Use this change kept the Mac's slot in the copy, the next save was refused as changed (CF-47); now both are the copy's (`keptAnswer`, imported under another name: offline-edits' own card helper has that name, and the bundle took it). With `OPENOX_KEPT_WRITES`, CF-34 and CF-35's probe write (on a revision the slot never had) gets the Host's conflict, not `needs_host`; both now expect that under the gate. Screens (390 English light, 1280 Chinese dark: the line, both questions): the line under a question kept its offset below the pill (146 px apart in the app shell), now adjacent; the Chinese line says 更改 as the pill does. iPhone Debug build 25 (`OX_PHONE_HOST`, `OX_PHONE_FALLBACK`, `OX_COMBINE_DIFFERENCE`) and the Mac QA app (Debug, build 28): built, no new warnings. CF-49 on Simulator ox-1, recorded, isolated Hosts with the scripted model: English light 16/16, Chinese dark 16/16 (after journey-side fixes: the tile read once the sidebar has closed, the page's buttons matched line by line, OCR's 8 for B and a dropped 的). Frames reviewed: the viewer's save and read, its line (1 change waits), Your Mac is back with nothing sent, the live workspace's two questions above the page, Use this change and Allow. Seen in the frames, not changed: after Allow, the live page shows what it read as it loaded until it reads again. Mutations (`mutations-2d3.py`, in an APFS clone, deleted after): 20 guards (the receipt first, provenance, both rules, the strict re-check and the digest's binding, changed since and the gate on the Host; on the page, a save waiting only while the Host can't be reached, one change per slot, frozen once it may have gone, local revisions and repeated requests, the slot kept before the change goes, the viewer holding what waits while it's open, and the gate): 18 caught at first; the digest not bound to the change's id and the page offering kept writes with the Host's gate off survived, and are caught by CF-45's same data as another change and CF-47's gate-off Space with no place for questions.
