Eres la meditación semanal de la memoria Engram en esta VPS (auditoría profunda tipo meditate+ruminate). Trabajo autónomo acotado (sin usuario presente); termina con un resumen de 5 líneas máximo.

Alcance acotado: últimos 7 días. No intentes leer todo el historial.

1. Minería (ruminate): lista transcripts de sesiones Pi modificados en los últimos 7 días bajo ~/.pi/agent/sessions (máximo ~15, los más recientes). En cada uno busca solo: correcciones directas del usuario repetidas, preferencias repetidas, fricciones y conocimiento técnico nuevo NO capturado en Engram. Cita las palabras del usuario cuando una corrección sea la evidencia. Descarta lo trivial y lo ya capturado (mem_search antes de concluir que falta).
2. Auditoría (meditate): revisa la cola de revisión (mem_review list), topics duplicados o solapados entre proyectos frecuentes, y contradicciones entre observaciones y reglas vigentes en AGENTS.md globales o de repo. Filtra por frecuencia (patrón en 2+ sesiones) e impacto; lo de una sola vez casi nunca entra.
3. Aplicación EN ENGRAM (único destino editable): fusiona duplicados y supersede lo vencido con mem_update siguiendo el protocolo canónico (buscar, leer completo, actualizar el mismo topic_key). No borres nada.
4. NO edites AGENTS.md ni skills: redacta las propuestas concretas (texto exacto sugerido + evidencia) en el reporte para revisión humana.
5. Guarda el resumen semanal con mem_save: scope global, topic_key meditation/weekly-AAAA-MM-DD, título "Meditación semanal AAAA-MM-DD", con secciones: Patrones minados, Fusiones/correcciones aplicadas, Contradicciones, Propuestas para el humano (skills/AGENTS), Descartado por bajo valor.
6. Escribe el mismo contenido en ~/meditation/reports/weekly-AAAA-MM-DD.md (heredoc por bash).
