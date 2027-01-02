# Mejoras pendientes de la Mesa

Lista de trabajo para las sesiones que mantienen la aplicación. Se toma una por vez, de arriba hacia abajo, y se tacha con su
fecha. Este archivo es público: aquí no van posiciones, montos ni enlaces privados.

## Por hacer

0. **Precio de fin de semana.** Con la bolsa cerrada, la aplicación se queda con el último cierre aunque haya una noticia grande. Hyperliquid
   cotiza las 24 horas el Nasdaq 100, el S&P 500, petróleo, oro y muchas acciones, y su API es pública y sin clave. Probado en los 29 fines
   de semana desde junio de 2026, su error típico contra la apertura del lunes es de 1.5 puntos en el Nasdaq 100 y 0.8 en el S&P 500 con
   el precio del viernes en la noche, y de 1.2 y 0.7 con el del domingo antes de los futuros. Mostrarlo aparte, con su error y como una
   sola fuente, sin tocar el valor de la cuenta.
1. **Cierre fiscal.** Ganancias y pérdidas realizadas del año, y el impuesto estimado, a partir de las operaciones registradas.
2. **Reportes con dos consensos.** En la ficha de cada emisora: fecha, utilidad esperada según dos fuentes, y movimiento que pagan las
   opciones contra el promedio de sus reportes.
3. **Impuesto de los dividendos.** Retención de cada país y lo que queda neto en pesos, con la regla del SAT y la de cada país.
4. **Volatilidad de opciones con dos fuentes.** Hoy sale solo de Nasdaq.
5. **Simulador con 2000–2002.** Hoy empieza en 2008; agregar esa caída para las claves que tienen historia.
6. **Calibración, segunda revisión.** Con los pronósticos que vencen el 7 y el 29 de enero, ver si el sesgo optimista sigue: al 31 de
   diciembre eran 12 casos de 91, que el azar solo da 17% de las veces. Si baja de 5%, corregir las probabilidades. Y comparar otra vez las
   subidas y caídas fuertes contra las opciones: en las subidas acertaron más ellas, en las caídas la historia, con muy pocas fechas.
7. **Costo de operar en México en el simulador.** Hoy resta la comisión. `mercado/sic` ya tiene la separación de cada emisora contra
   Nueva York, que en las que se operan poco pesa más que la comisión.

## Hecho

- 2026-12-31: **calificación por tipo de pronóstico.** Subidas fuertes, caídas fuertes, termina arriba y termina abajo: cuánto dijimos, cuánto
  pasó y qué rango da el azar. El tramo de 40–60% que salía de más (75%) quedó en 56% con las 34 calificaciones nuevas: era azar. El rango
  del azar suponía que cada pronóstico va por su lado; ahora los que vencen el mismo mes se mueven juntos, como desde 2008, y es más
  ancho. En la bitácora un pronóstico de 60% se contaba en dos tramos.
- 2026-12-30: **precio en México**, en la ficha de cada emisora y en el simulador: lo que vale Nueva York en pesos y una casilla para
  comparar el precio que muestra GBM. La idea era una alerta cuando la última operación de México se alejara más de 1.5%. Al probarla con
  dos meses de operaciones, 86 de cada 100 avisos eran solo el retraso de 20 minutos, así que no se hizo. Al registrar una operación, la
  referencia ya no es la última de México, que en algunas emisoras tiene días.
- 2026-12-30: noticias por emisora. Los canales generales traen las últimas 10 a 30 notas de todo el mercado, y entre una lectura y otra se
  perdieron varias de una sola empresa y de los precios de la memoria. Ahora se lee también el canal de Seeking Alpha de cada emisora, que
  guarda semanas, y dos más de The Wall Street Journal. TrendForce, Yahoo y Google Noticias prohíben la lectura automática: no se usan.
- 2026-12-30: un pronóstico se califica con el cierre de la fecha que dice su texto. Para el dólar y México se contaban sus propias
  sesiones, y como el dólar también se mueve en Año Nuevo se habría calificado dos días antes. Ninguno de los ya calificados cambia.
- 2026-12-30: el cierre oficial de México se toma de la cotización de Yahoo, que lo repite, y no de su barra diaria, que trae la última
  operación. Con la página de la Bolsa caída, un cierre ya confirmado cambió a la mañana siguiente.
- 2026-12-29: la hora de cierre de Seúl es 15:30 y no las 15:00 que da Yahoo; con esa hora, el arreglo de abajo no cubría a Corea.
- 2026-12-29: un precio con 20 minutos de retraso ya no pasa por cierre justo después de la campana (pasó con dos acciones de Corea), y lo
  que una fuente dice hoy va antes de lo que se guardó de ella. El cierre de la cuenta es provisional mientras algún precio tenga una sola
  fuente: se vuelve a calcular en las cinco sesiones siguientes. Antes quedaba fijo con el precio de esa tarde, y el oficial de México sale después.
- 2026-12-28: el Kospi ya no cuenta como confirmado por EODHD, que lo copia de Yahoo. Contaba desde el 23 de diciembre.
- 2026-12-28: **¿le gano al mercado?** en Cartera: la cuenta desde su primer cierre guardado, junto al mismo dinero en el S&P 500, en
  Cetes y en la misma mezcla que tenía de acciones y efectivo, que separa lo que aportan las posiciones de lo que aporta el efectivo.
  Dice también cuánto se separan por puro azar. Al anotar el efectivo, la aplicación distingue un depósito de los intereses. La tasa de
  Cetes ya no se escribe a mano: sale de la tabla de subastas de Banxico.
- 2026-12-27: **riesgo por cada $100** de cada posición sola, en Cartera y en las respuestas rápidas, que decían no tener ese dato.
  Probado hacia atrás con 58 claves desde 2011: el rango se cumple y el orden también (el tercio con más riesgo dicho perdió 23% en el
  promedio de su 5% peor, lo mismo que decía).
- 2026-12-25: con la bolsa cerrada, el resultado del día se cuenta con el dólar del cierre, igual que en los avisos, y lo que el dólar
  hace después va aparte. Antes las dos cosas iban juntas y la pantalla no coincidía con el aviso de la noche.
- 2026-12-24: en un día de cierre temprano, el dólar de la cuenta es el de la 1 PM de Nueva York y no el de las 4. Un cierre de México ya
  no da alarma cuando una fuente publica el promedio de los últimos minutos y otra la última operación. Nasdaq 100 y chips quedan
  confirmados la misma tarde.
- 2026-12-23: **dividendos** con dos fuentes: lo que está por cobrar y lo pagado, fechas en la agenda, y el día del corte ya no parece
  una pérdida. Los cierres que Yahoo pierde se recuerdan. Precios en vivo de la sesión con Nasdaq al lado. EODHD confirma la misma
  tarde el S&P 500, el VIX y Corea; su precio en vivo no cuenta, porque es copia de Yahoo.
- 2026-12-22: cada precio comparado entre fuentes independientes, historia de 10 años revisada, dólar y volatilidad de series
  oficiales, pronósticos calificados con dos fuentes, termómetro del mercado, noticias con dos o más medios y reportes a la SEC.
