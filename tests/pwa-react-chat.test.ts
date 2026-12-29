import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePromptToken, replacePromptToken } from "../client/src/lib/prompt-token.ts";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..", "client", "src");

function source(name: string): string {
  const path = join(srcDir, name);
  assert.ok(existsSync(path), `${name} existe en la app React`);
  return readFileSync(path, "utf8");
}

test("the chat view renders bubbles per role, not a session card", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /\/thread/, "lee el hilo del daemon, no respuestas guionadas");
  assert.match(chat, /assistant/, "hay burbuja del asistente");
  assert.match(chat, /user/, "y del usuario");
});

test("thinking shows only when present, collapsed by default", () => {
  const chat = source("chat.tsx");
  const thinking = source("components/primitives/ThinkingState.tsx");
  assert.match(chat, /thinking/, "el thinking se muestra");
  assert.match(chat, /ThinkingState/, "usa el componente ThinkingState para el rastro de pensamiento");
  assert.match(chat, /ThinkingState[\s\S]*?entry\.text\s*&&\s*entry\.text\.trim\(\)\.length\s*>\s*0/, "no genera un globo de texto vacío tras pensar si no hay texto");
  assert.doesNotMatch(thinking, /minHeight:\s*working\s*\|\|\s*expanded\s*\?\s*176/, "ThinkingState no reserva 176px vacíos debajo de pensamientos cortos");
});

test("expanded tool output wraps cleanly and never truncates lines with ellipsis", () => {
  const chat = source("chat.tsx");
  const chips = source("components/ToolChips.tsx");
  assert.doesNotMatch(chat, /line\.length > 200/, "toolToStep no recorta las líneas de salida a 200 caracteres");
  assert.doesNotMatch(chips, /visibleDetail\.map\([\s\S]*?truncate/, "ToolChips no trunca con puntos suspensivos las líneas expandidas");
  assert.match(chips, /whitespace-pre-wrap/, "ToolChips envuelve el texto completo de la salida");
});

test("note entries align left within the thread column instead of centered", () => {
  const chat = source("chat.tsx");
  assert.match(
    chat,
    /entry\.role === "note"[\s\S]{0,600}text-left/,
    "las notas del sistema se alinean a la izquierda dentro de la columna centrada"
  );
  assert.doesNotMatch(
    chat,
    /entry\.role === "note"[\s\S]{0,600}text-center/,
    "las notas del sistema no se centran al medio"
  );
});

test("pending approvals stay visible inside the thread", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /approvals/, "lo pendiente se ve en el hilo, no solo en insignia");
  assert.match(chat, /pendiente/, "y se dice en palabras");
});

test("ApprovalCard is wired to render structured questions in the thread", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /ApprovalCard/, "importa y monta ApprovalCard para preguntas estructuradas");
  assert.match(chat, /(?:primaryApproval|approvals\[0\])\.questions/, "renderiza la tarjeta interactiva si la aprobación trae preguntas");
});

test("the chat header clears the Dynamic Island and the back button is tappable", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /safe-area-inset-top/, "el header deja aire arriba");
  assert.match(chat, /size-11|h-11.*w-11|44/, "el botón atrás mide dedo, no migaja");
});

test("offline is said out loud instead of spinning forever", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /sin conexi[oó]n/i, "el hilo dice cuando no hay red");
  assert.match(chat, /visibilitychange|online/, "y retoma al volver");
});

test("the chat root stays full height, the composer lifts instead of the root shrinking", () => {
  const chat = source("chat.tsx");
  assert.ok(!chat.includes("useVisualHeight"), "la raíz no se encoge: eso sobrecompensaba");
  assert.match(chat, /h-dvh/, "raíz completa siempre");
  assert.match(chat, /keyboardHeight/, "el lift lo manda el hook del teclado");
});

test("the composer placeholder does not repeat the session title", () => {
  const chat = source("chat.tsx");
  assert.ok(!chat.includes("Mensaje para ${"), "el nombre ya está en el header");
  assert.match(chat, /placeholder=\{?"Escribe un mensaje/, "placeholder simple");
});

test("the composer grows with the text up to a cap, then scrolls inside", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /scrollHeight/, "mide lo que escribe para crecer");
  assert.match(chat, /max-h|maxHeight|112/, "con tope, no infinito");
});

test("mobile chat prevents horizontal scrolling and uses full screen width", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /touch-pan-y overflow-x-hidden overflow-y-auto/, "el hilo solo permite pan vertical y corta overflow X");
  assert.match(chat, /ref=\{contentRef\} className="mx-auto flex min-w-0 w-full max-w-\[48rem\]/, "el contenedor de mensajes declara min-w-0");
  assert.match(chat, /\[&_pre\]:overflow-x-hidden \[&_pre\]:whitespace-pre-wrap \[&_pre\]:\[overflow-wrap:anywhere\]/, "los bloques de código se ajustan al ancho móvil");
  assert.match(chat, /pr-0 sm:pr-8/, "los mensajes del asistente aprovechan todo el ancho en móvil");

  const streaming = source("lib/streaming-text.tsx");
  assert.match(streaming, /min-w-0 w-full max-w-full \[overflow-wrap:anywhere\]/, "el texto en streaming envuelve tokens largos");

  const scroll = source("scroll.css");
  assert.match(scroll, /overflow-x:\s*clip;/, "html y body recortan el desborde horizontal");
});

test("the composer expands from wrapped height before paint instead of draft.length > 80", () => {
  const chat = source("chat.tsx");
  assert.doesNotMatch(chat, /draft\.length\s*>\s*80/, "no usa umbral fijo de 80 caracteres que deja texto envuelto en píldora");
  assert.match(
    chat,
    /const composerExpanded = draft\.includes\("\\n"\) \|\| composerWrapped \|\| Boolean\(pendingImage\);/,
    "un solo estado derivado gobierna borde, grid y controles del composer"
  );
  assert.match(
    chat,
    /useLayoutEffect\(\(\) => \{[\s\S]*scrollHeight > COMPOSER_SINGLE_LINE_MAX_PX[\s\S]*setComposerWrapped\(true\)/,
    "expande por scrollHeight real antes del pintado"
  );
  assert.match(chat, /if \(draft\.length === 0\) \{\s*setComposerWrapped\(false\);/, "vuelve a píldora solo al vaciar el borrador");
  assert.match(chat, /grid items-center gap-x-1 gap-y-1\.5/, "los controles de la barra quedan centrados verticalmente");
  assert.match(
    chat,
    /draft\.length === 0 && !composerExpanded \? "overflow-hidden whitespace-nowrap text-ellipsis" : ""/,
    "el placeholder vacío no se envuelve en dos líneas ni estira la píldora"
  );
  assert.match(chat, /composerExpanded \? "gap-2 rounded-\[18px\] p-2" : "gap-1\.5 rounded-\[14px\] p-1\.5"/, "el radio cambia junto con el layout apilado");
  assert.match(chat, /composerExpanded \? "col-span-full col-start-1 row-start-1" : "col-start-2 row-start-1"/, "el textarea pasa a fila completa al expandirse");
});

test("inputs are 16px so iOS never focus-zooms and breaks the layout", () => {
  const chat = source("chat.tsx");
  const textarea = chat.match(/<textarea[\s\S]*?\/>/);
  assert.ok(textarea, "existe el textarea del composer");
  assert.match(textarea[0], /text-\[16px\]/, "el textarea usa 16px en móvil para evitar zoom de iOS");

  const approvalCard = source("components/primitives/ApprovalCard.tsx");
  const customInput = approvalCard.match(/<input[\s\S]*?\/>/);
  assert.ok(customInput, "existe el input propio de ApprovalCard");
  assert.match(customInput[0], /text-\[16px\]/, "el input de ApprovalCard usa 16px en móvil para evitar zoom de iOS");

  assert.match(chat, /\[&_code\]:\[word-break:break-word\]/, "code envuelve tokens largos en WebKit");
  assert.match(chat, /\[&_li\]:min-w-0 \[&_li\]:\[overflow-wrap:anywhere\]/, "li envuelve tokens largos en WebKit");
  assert.match(chat, /<header className="flex w-full max-w-full min-w-0 /, "header queda acotado al ancho móvil");

  const scroll = source("scroll.css");
  assert.match(scroll, /html,\s*body\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;/, "html y body acotan su ancho al 100%");
});

test("a debug overlay exposes the real viewport numbers on demand", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /debug/, "solo con ?debug=1, nunca por defecto");
  assert.match(chat, /clientHeight|activeElement/, "raíz real y foco, no suposiciones");
});

test("the composer pre-lifts before focus so Safari never scrolls the page", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /useKeyboardHeight/, "mide el teclado con el hook dedicado");
  assert.match(chat, /onMouseDown/, "actúa antes del foco, no después");
  assert.match(chat, /preventScroll/, "Safari no decide por nosotros");
  assert.match(chat, /translateY/, "el lift es transform GPU, no reflow");
});

test("keyboard height settles before committing, no transient jumps", () => {
  const hook = source("lib/use-keyboard-height.ts");
  assert.match(hook, /80|STABILITY/, "filtro de estabilidad, no lista quemada");
  assert.match(hook, /orientationchange/, "rotar resetea lo aprendido");
  const lock = source("lib/use-scroll-lock.ts");
  assert.match(lock, /scrollY/, "la red cubre el cambio de teclado sin mousedown");
  const chat = source("chat.tsx");
  assert.match(chat, /useScrollLock\(isKeyboardVisible\)/, "el hilo la activa al escribir");
});

test("the vendored keyboard technique carries its attribution", () => {
  const notices = readFileSync(join(srcDir, "..", "THIRD-PARTY-NOTICES.md"), "utf8");
  assert.match(notices, /ios-pwa-keyboard-fix/, "quién y con qué licencia");
  assert.match(notices, /MIT/, "MIT verificado en su LICENSE");
});

test("the messages ride up with the composer, never hidden behind it", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /paddingBottom:\s*keyboardHeight/, "el hilo deja sitio al teclado");
  assert.match(chat, /msgsRef/, "el puerto tiene su propio ref");
  assert.match(chat, /scrollTo\(\{\s*top:\s*msgsRef/, "nuevas entradas bajan el puerto");
  assert.match(chat, /isKeyboardVisible[\s\S]{0,300}scrollTop\s*=/, "al abrir el teclado baja al final exacto");
  assert.ok(!chat.includes("ref={bottom}"), "sin espaciador que deje el padding fuera");
  assert.match(chat, /observer\.observe\(el\)/, "observa cambios de altura del propio puerto (p. ej. al abrir/cerrar Tareas en móvil)");
});

test("the view polls for what is new and shows typing honestly", () => {
  const chat = source("chat.tsx");
  const auth = source("lib/auth-headers.ts");
  assert.match(chat, /since/, "pide solo lo nuevo con cursor");
  assert.match(chat, /authHeaders\(token\)/, "envía cabecera de autenticación cuando hay token");
  assert.match(auth, /Authorization:\s*`Bearer \$\{token\}`/, "authHeaders construye Bearer token cuando existe");
  // El pedido del usuario reemplazó la línea "escribiendo…" por el indicador de
  // trabajo en el hilo. La intención del marcador se conserva: la UI sigue
  // diciendo que trabaja, atada a la actividad viva.
  assert.match(chat, /WorkIndicator|pensando|trabajando/i, "indica que trabaja desde la actividad viva");
});

test("the composer autofocuses without scrolling when entering a reachable session", () => {
  const chat = source("chat.tsx");
  assert.match(
    chat,
    /useEffect\(\(\) => \{\s*if \(reachable === false\) return;[\s\S]*?draftRef\.current\?\.focus\(\{ preventScroll: true \}\);[\s\S]*?\}, \[sessionId, reachable\]\);/,
    "enfoca el textarea al abrir una sesión alcanzable sin mover el scroll"
  );
});

test("the composer exposes the stop control and posts abort beside send", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /\/abort/, "el control de parada hace POST a ./abort");
  assert.match(chat, /aria-label="Detener"/, "el botón de parada tiene accesibilidad");
  assert.match(chat, /detenido/, "el estado muestra mensaje honesto de detenido");
  assert.match(chat, /no se pudo detener/, "y muestra mensaje cuando falla");
  assert.match(chat, /workLabel|isWorking/, "el botón de detener se basa en la actividad viva");
});

test("the stop control never escapes its state union", () => {
  const chat = source("chat.tsx");
  // Un `as never` deja pasar un objeto donde va un literal, y el estado se
  // queda mintiendo: el cast que vivía acá hacía que un error de red nunca
  // mostrara «no se pudo detener». Lo encontró la revisión nativa (R2/R3),
  // no el typechecker, que acepta el escape. Este pin lo cierra.
  assert.ok(!chat.includes("as never"), "sin escapes de tipo en el estado del composer");
});

test("the send button still exists beside the stop control", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /aria-label="Enviar"/, "el botón enviar sigue existiendo");
  assert.match(chat, /\/send/, "y sigue enviando follow-up a ./send");
});


test("headerState announces connecting while the session is starting", () => {
  const chat = source("chat.tsx");
  assert.match(
    chat,
    /export function headerState\(activity: string, source\?: string, reachable\?: boolean\): string \{[\s\S]*?if \(activity === "starting"\) return "conectando con pi…";/,
    "la cabecera dice conectando con pi… mientras arranca"
  );
  assert.match(chat, /if \(activity === "error"\) return "algo falló en la sesión";[\s\S]*?return "";/, "el resto de estados sigue igual");
});

test("a starting session keeps the composer alive, shows a calm empty state and queues sends", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /Conectando con Pi…/, "dice Conectando con Pi… mientras arranca");
  assert.match(
    chat,
    /Puedes escribir ahora; tu mensaje se enviará automáticamente\./,
    "tranquiliza al usuario: puede escribir ya"
  );
  assert.match(chat, /Sesión lista/, "cuando está lista muestra Sesión lista");
  assert.match(chat, /Escribe tu primer mensaje para comenzar\./, "guía el primer mensaje");
  assert.match(
    chat,
    /<BotIcon state=\{activity === "starting" \? "working" : "idle"\} \/>/,
    "el bot anima según el estado de conexión"
  );
  assert.match(chat, /queuedSendsRef/, "guarda los envíos hechos mientras conecta");
  assert.doesNotMatch(chat, /enviando en cuanto pi conecte…/, "sin línea de estado de envío en cola: el eco en gris ya lo dice");
  assert.doesNotMatch(chat, /llega como turno nuevo/, "sin texto redundante de «enviado»: el usuario ya vio su mensaje");
  assert.match(chat, /text-ink-3 opacity-60 transition-\[color,opacity\] duration-300/, "el eco optimista va en gris atenuado hasta que el agente lo lee");
  assert.match(chat, /activityRef\.current !== "starting"/, "no pinta sin conexión mientras arranca");
  assert.match(chat, /const isReachable = reachable !== false;/, "el composer permanece habilitado al arrancar");
  assert.match(chat, /queuedSendsRef\.current\.length === 0/, "vacía la cola al salir de starting");
});

test("empty ready chat offers a button to resume an older session while blocking already-open ones", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /Retomar sesión anterior/, "muestra el botón para retomar una sesión anterior en el chat vacío");
  assert.match(chat, /workspaces\/\$\{encodeURIComponent\(workspaceId\)\}\/sessions/, "carga las sesiones previas del workspace");
  assert.match(chat, /isSessionAlreadyOpen/, "bloquea retomar sesiones ya abiertas en la web");
  assert.match(chat, /Abierta/, "etiqueta visualmente las sesiones ya abiertas");
  assert.match(chat, /onResumeSession/, "delega el reemplazo limpio de la sesión vacía al padre");

  const main = source("main.tsx");
  assert.match(main, /onResumeSession=/, "main.tsx conecta el botón de retomar sesión anterior del chat vacío");
  assert.match(main, /openSessionIds=/, "main.tsx pasa las sesiones abiertas a ChatView y WorkspacesSection");
  assert.match(main, /\.\/sessions\/stop/, "detiene la sesión vacía antes de retomar la sesión anterior en el mismo workspace");
});

test("PromptBar parses trailing @ and / tokens and replaces them cleanly", () => {
  assert.deepEqual(parsePromptToken("@"), { kind: "at", query: "", start: 0 });
  assert.deepEqual(parsePromptToken("revisa @src/chat"), { kind: "at", query: "src/chat", start: 7 });
  assert.deepEqual(parsePromptToken("/comp"), { kind: "slash", query: "comp", start: 0 });
  assert.equal(parsePromptToken("hola@correo.com"), null);
  assert.equal(parsePromptToken("texto normal"), null);

  assert.equal(
    replacePromptToken("revisa @src/ch", { start: 7 }, "@src/chat.tsx"),
    "revisa @src/chat.tsx "
  );
  assert.equal(replacePromptToken("hola", null, "/compact"), "hola /compact ");
});

test("PromptBar uses tactile square controls, gliding menus, keyboard nav, and rainbow sweep", () => {
  const chat = source("chat.tsx");
  assert.match(chat, /rounded-\[14px\] p-1\.5/, "usa el marco compacto rounded-[14px] p-1.5");
  assert.match(chat, /rounded-\[8px\]/, "usa botones táctiles cuadrados rounded-[8px]");
  assert.match(chat, /parsePromptToken\(draft\)/, "abre menús @ y / al escribir en el textarea");
  assert.match(chat, /event\.key === "ArrowDown"/, "navega el menú con flechas");
  assert.match(chat, /event\.key === "Escape"/, "cierra el menú con Escape");
  assert.match(chat, /<GlideMenu /, "el selector de modelo usa GlideMenu");
  assert.match(chat, /promptbar-rainbow-sweep/, "dispara el destello arcoíris al cambiar de modelo");
  assert.match(chat, /promptbar-eq-bar/, "muestra barras de ecualizador al dictar");
  assert.match(
    chat,
    /\{activeMenu === "at" && filesError && \(\s*<p role="status"[^>]*>\s*no se pudieron listar los archivos de esta sesión/,
    "muestra el fallo de listado de archivos incluso cuando existen otros ítems en el menú @"
  );

  const motion = source("motion.css");
  assert.match(motion, /@keyframes promptbar-rainbow-sweep/, "define la animación de barrido arcoíris");
  assert.match(motion, /@keyframes promptbar-eq/, "define la animación de ecualizador de dictado");
});
