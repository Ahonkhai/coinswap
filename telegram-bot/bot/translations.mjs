// [FBP] fbp-backend · Customer-facing Telegram copy. Each row is one complete phrase: EN, RU, ZH, ES, FR.
// {0}… are interpolated data, never translated. Addresses, copy_text and callback identifiers bypass this catalog.
export const languages = { ru: 'Русский', en: 'English', zh: '中文', es: 'Español', fr: 'Français' };
const rows = `Which coin are you sending?|Какую монету вы отправляете?|您要发送哪种币？|¿Qué moneda vas a enviar?|Quelle monnaie envoyez-vous ?
Contact Support|Связаться с поддержкой|联系客服|Contactar con soporte|Contacter l’assistance
0.3% fee|Комиссия 0,3 %|手续费 0.3%|Comisión del 0,3 %|Frais de 0,3 %
Networks: {0}|Сети: {0}|网络：{0}|Redes: {0}|Réseaux : {0}
Unavailable: TRON, BEP-20 and TON.|Недоступны: TRON, BEP-20 и TON.|不可用：TRON、BEP-20 和 TON。|No disponibles: TRON, BEP-20 y TON.|Indisponibles : TRON, BEP-20 et TON.
Website order. Check the recipient before confirming.|Заказ с сайта. Проверьте адрес получателя.|网站订单。确认前请核对收款地址。|Pedido web. Revisa la dirección antes de confirmar.|Commande du site. Vérifiez le destinataire avant de confirmer.
This checkout has closed.|Этот заказ закрыт.|此结账已关闭。|Este pedido se ha cerrado.|Cette commande est fermée.
Order not opened. Start a new checkout on the website.|Заказ не открыт. Начните новый заказ на сайте.|未创建订单。请在网站上重新开始。|No se abrió el pedido. Inicia otro en el sitio.|Commande non créée. Recommencez sur le site.
Tap one. No account needed.|Выберите монету. Регистрация не нужна.|请选择，无需注册。|Elige una. No necesitas cuenta.|Choisissez une monnaie. Aucun compte requis.
Which network is your {0} on?|В какой сети ваши {0}?|您的 {0} 在哪个网络上？|¿En qué red tienes {0}?|Sur quel réseau se trouvent vos {0} ?
Use the one your wallet sends on.|Выберите сеть отправки в кошельке.|请选择与钱包转出时相同的网络。|Elige la misma red que en tu cartera.|Choisissez le même réseau que dans votre portefeuille.
Wrong network = lost funds.|В другой сети средства будут потеряны.|网络选错会导致资金丢失。|Una red incorrecta puede causar la pérdida de fondos.|Un réseau incorrect peut entraîner la perte des fonds.
Which coin do you want to get?|Какую монету хотите получить?|您想收到哪种币？|¿Qué moneda quieres recibir?|Quelle monnaie souhaitez-vous recevoir ?
You send {0} on {1}.|Вы отправляете {0} в сети {1}.|您将通过 {1} 发送 {0}。|Envías {0} por {1}.|Vous envoyez {0} sur {1}.
Paste your {0} address|Вставьте свой адрес {0}|请粘贴您的 {0} 收款地址|Pega tu dirección de {0}|Collez votre adresse {0}
Network: {0}|Сеть: {0}|网络：{0}|Red: {0}|Réseau : {0}
Starts with T.|Начинается с T.|以 T 开头。|Empieza por T.|Commence par T.
Starts with r. Tag? Add it after a space.|Начинается с r. Если нужна метка, добавьте её через пробел.|以 r 开头。如需标签，请空一格后输入。|Empieza por r. Si necesita etiqueta, añádela tras un espacio.|Commence par r. Ajoutez le tag après une espace si nécessaire.
Starts with addr1.|Начинается с addr1.|以 addr1 开头。|Empieza por addr1.|Commence par addr1.
Starts with 4 or 8.|Начинается с 4 или 8.|以 4 或 8 开头。|Empieza por 4 u 8.|Commence par 4 ou 8.
Use a personal TON mainnet wallet. Payout comments are not supported.|Укажите личный кошелёк основной сети TON. Комментарии к выплатам не поддерживаются.|请使用个人 TON 主网钱包。付款不支持附言。|Usa una cartera personal de la red principal TON. No se admiten comentarios en los pagos.|Utilisez un portefeuille personnel sur le réseau principal TON. Les paiements ne prennent pas en charge les commentaires.
Not a valid {0} address. Check it and paste again.|Неверный адрес {0}. Проверьте и вставьте снова.|{0} 地址无效，请检查后重新粘贴。|La dirección de {0} no es válida. Compruébala y vuelve a pegarla.|Adresse {0} invalide. Vérifiez-la et collez-la à nouveau.
How much {0}?|Сколько {0} отправить?|要发送多少 {0}？|¿Qué cantidad de {0}?|Quel montant en {0} ?
Type a number, like 100.|Введите число, например 100.|请输入数字，例如 100。|Escribe un número, por ejemplo 100.|Saisissez un nombre, par exemple 100.
Floating rate:|Плавающий курс:|浮动汇率：|Tipo de cambio flotante:|Taux flottant :
Minimum:|Минимум:|最低金额：|Mínimo:|Minimum :
Check your swap|Проверьте обмен|请核对兑换信息|Revisa el cambio|Vérifiez votre échange
Send:|Отправка:|发送：|Envías:|Envoi :
Get: ≈|К получению: ≈|预计收到：≈|Recibes: ≈|Réception : ≈
To:|На адрес:|收款地址：|A:|Destinataire :
Tag:|Метка:|标签：|Etiqueta:|Tag :
The final amount can change before payout.|Итоговая сумма может измениться до выплаты.|最终金额可能在付款前发生变化。|El importe final puede variar antes del pago.|Le montant final peut changer avant le versement.
Price changed. Review the updated estimate before confirming.|Курс изменился. Проверьте новый расчёт перед подтверждением.|价格已变动，请核对新报价后再确认。|El precio ha cambiado. Revisa el nuevo importe antes de confirmar.|Le prix a changé. Vérifiez la nouvelle estimation avant de confirmer.
New orders are temporarily unavailable. Try again later.|Новые заказы временно недоступны. Попробуйте позже.|暂时无法创建新订单，请稍后再试。|No se admiten nuevas órdenes por el momento. Inténtalo más tarde.|Les nouveaux ordres sont temporairement indisponibles. Réessayez plus tard.
Confirm|Подтвердить|确认|Confirmar|Confirmer
Change amount|Изменить сумму|更改金额|Cambiar importe|Modifier le montant
Start over|Начать заново|重新开始|Volver a empezar|Recommencer
Back|Назад|返回|Atrás|Retour
New swap|Новый обмен|新兑换|Nuevo cambio|Nouvel échange
Copy address|Скопировать адрес|复制地址|Copiar dirección|Copier l’adresse
Copy amount|Скопировать сумму|复制金额|Copiar importe|Copier le montant
Copy comment|Скопировать комментарий|复制附言|Copiar comentario|Copier le commentaire
Required comment:|Обязательный комментарий:|必填附言：|Comentario obligatorio:|Commentaire obligatoire :
Copy the comment exactly. Without it your payment cannot be credited automatically.|Скопируйте комментарий без изменений. Без него платёж нельзя зачислить автоматически.|请原样复制附言，否则无法自动入账。|Copia el comentario exactamente. Sin él no se puede acreditar el pago automáticamente.|Copiez exactement le commentaire. Sans lui, le paiement ne pourra pas être crédité automatiquement.
Send exactly|Отправьте ровно|请准确发送|Envía exactamente|Envoyez exactement
No tag needed.|Метка не нужна.|无需标签。|No se necesita etiqueta.|Aucun tag nécessaire.
You get ≈|Вы получите ≈|预计收到 ≈|Recibes ≈|Vous recevez ≈
Pay within 60 min, by|Оплатите в течение 60 мин, до|请在 60 分钟内付款，截止时间：|Paga en 60 min, antes de|Payez sous 60 min, avant
Wrong coin or network = lost funds|Неверная монета или сеть приведёт к потере средств|币种或网络选错会导致资金丢失|Una moneda o red incorrecta puede causar la pérdida de fondos|Une monnaie ou un réseau incorrect peut entraîner la perte des fonds
Order {0} · {1}|Заказ {0} · {1}|订单 {0} · {1}|Orden {0} · {1}|Ordre {0} · {1}
Waiting for deposit|Ожидаем перевод|等待入金|Esperando depósito|En attente du dépôt
Deposit seen|Перевод обнаружен|已检测到入金|Depósito detectado|Dépôt détecté
Part received|Получена часть|部分到账|Recibido en parte|Dépôt partiel
Payout pending|Ожидается выплата|待付款|Pago pendiente|Versement en attente
Done|Выплачено|已完成|Completado|Terminé
Expired|Истёк срок|已过期|Caducado|Expiré
{0} seen on {1}.|Обнаружено {0} в сети {1}.|已在 {1} 检测到 {0}。|Se detectaron {0} en {1}.|{0} détectés sur {1}.
Confirms in {0}.|Время подтверждения: {0}.|预计确认时间：{0}。|Tiempo de confirmación: {0}.|Délai de confirmation : {0}.
about a minute|около минуты|约一分钟|un minuto aproximadamente|environ une minute
about {0} minutes|около {0} мин|约 {0} 分钟|unos {0} minutos|environ {0} minutes
under a minute|меньше минуты|不到一分钟|menos de un minuto|moins d’une minute
a few seconds|несколько секунд|几秒|unos segundos|quelques secondes
Still to send:|Осталось отправить:|还需发送：|Falta enviar:|Reste à envoyer :
{0} of {1} confirmed.|Подтверждено {0} из {1}.|已确认 {0}，应付 {1}。|Confirmado: {0} de {1}.|Confirmé : {0} sur {1}.
{0} confirmed.|Подтверждено: {0}.|已确认 {0}。|Confirmado: {0}.|Confirmé : {0}.
Estimated payout: {0}|Ожидаемая выплата: {0}|预计付款：{0}|Pago estimado: {0}|Versement estimé : {0}
{0} sent to:|{0} отправлены на адрес:|{0} 已发送至：|{0} enviados a:|{0} envoyés à :
Transaction:|Транзакция:|交易：|Transacción:|Transaction :
No deposit arrived. Send /start to swap again.|Перевод не поступил. Для нового обмена отправьте /start.|未收到入金。发送 /start 重新兑换。|No llegó ningún depósito. Usa /start para otro cambio.|Aucun dépôt reçu. Envoyez /start pour recommencer.
Too small. Send at least {0}.|Сумма мала. Отправьте не менее {0}.|金额太小，请至少发送 {0}。|Importe insuficiente. Envía al menos {0}.|Montant insuffisant. Envoyez au moins {0}.
Prices are updating. Try again in a minute.|Курс обновляется. Попробуйте через минуту.|价格正在更新，请一分钟后重试。|Se están actualizando los precios. Inténtalo en un minuto.|Les prix sont en cours de mise à jour. Réessayez dans une minute.
Too small. Try a bigger amount.|Сумма мала. Увеличьте её.|金额过小，请输入更大金额。|Importe demasiado pequeño. Auméntalo.|Montant trop faible. Augmentez-le.
Type only a number, like 100.|Введите только число, например 100.|请只输入数字，例如 100。|Escribe solo un número, por ejemplo 100.|Saisissez uniquement un nombre, par exemple 100.
You already have 3 open orders. Pay one of those, or try again in an hour.|У вас уже 3 открытых заказа. Оплатите один или попробуйте через час.|已有三个待付款订单。请先支付一个，或一小时后重试。|Ya tienes tres órdenes abiertas. Paga una o espera una hora.|Vous avez déjà trois ordres ouverts. Payez-en un ou réessayez dans une heure.
Use the newest card.|Используйте последнюю карточку.|请使用最新的卡片。|Usa la tarjeta más reciente.|Utilisez la carte la plus récente.
Send /start to begin.|Отправьте /start для начала.|发送 /start 开始。|Envía /start para empezar.|Envoyez /start pour commencer.
No orders yet. Send /start to swap.|Заказов пока нет. Для обмена отправьте /start.|暂无订单。发送 /start 兑换。|Sin órdenes. Envía /start para cambiar.|Aucun ordre. Envoyez /start pour échanger.
Nothing to cancel. Send /start to swap.|Нет обмена для отмены. Отправьте /start.|没有可取消的兑换。发送 /start 开始。|Nada que cancelar. Envía /start para cambiar.|Rien à annuler. Envoyez /start pour échanger.
Order {0} closes on its own if you do not pay.|Если не оплатить заказ {0}, он закроется автоматически.|未付款时，订单 {0} 会自动关闭。|La orden {0} se cierra sola si no pagas.|L’ordre {0} expire automatiquement sans paiement.
Canceled. Send /start to begin again.|Отменено. Отправьте /start, чтобы начать снова.|已取消。发送 /start 重新开始。|Cancelado. Envía /start para volver a empezar.|Annulé. Envoyez /start pour recommencer.
Send /start to swap, or /help.|Для обмена отправьте /start, для справки — /help.|发送 /start 兑换，或 /help 查看帮助。|Envía /start para cambiar o /help para ayuda.|Envoyez /start pour échanger ou /help pour l’aide.
Tap a button above, or send /start.|Нажмите кнопку выше или отправьте /start.|请点击上方按钮或发送 /start。|Pulsa un botón de arriba o envía /start.|Appuyez sur un bouton ci-dessus ou envoyez /start.
Language saved.|Язык сохранён.|语言已保存。|Idioma guardado.|Langue enregistrée.
How it works|Как это работает|使用说明|Cómo funciona|Fonctionnement
1. Pick what you send and what you get.|1. Выберите монеты отправки и получения.|1. 选择发送和接收的币种。|1. Elige las monedas que envías y recibes.|1. Choisissez les monnaies à envoyer et recevoir.
2. Paste your address, type the amount.|2. Вставьте адрес и введите сумму.|2. 粘贴收款地址并输入金额。|2. Pega tu dirección e indica el importe.|2. Collez votre adresse et indiquez le montant.
3. Follow the deposit instructions on your order.|3. Следуйте инструкциям по переводу в заказе.|3. 按照订单上的入金说明转账。|3. Sigue las instrucciones de depósito de la orden.|3. Suivez les instructions de dépôt de votre ordre.
4. After confirmation, track the payout with /status.|4. После подтверждения проверьте статус выплаты командой /status.|4. 入金确认后，可通过 /status 查看付款进度。|4. Tras la confirmación, consulta el estado del pago con /status.|4. Après confirmation, suivez le versement avec /status.
/start  new swap|/start  новый обмен|/start  新兑换|/start  nuevo cambio|/start  nouvel échange
/status  your order|/status  ваш заказ|/status  您的订单|/status  tu orden|/status  votre ordre
/cancel  stop|/cancel  отменить|/cancel  取消|/cancel  cancelar|/cancel  annuler
We never ask for keys or recovery phrases.|Мы никогда не просим ключи или фразы восстановления.|我们绝不会索要私钥或助记词。|Nunca pedimos claves ni frases de recuperación.|Nous ne demandons jamais vos clés ni votre phrase de récupération.
Your ID: {0}|Ваш ID: {0}|您的 ID：{0}|Tu ID: {0}|Votre ID : {0}
Compare an estimate. No wallet connection or deposit.|Посмотрите расчёт без подключения кошелька и депозита.|查看估算，无需连接钱包或入金。|Consulta una estimación sin conectar tu cartera ni depositar.|Consultez une estimation sans connecter votre portefeuille ni déposer de fonds.
Send {0}. Which coin do you want?|Отправка {0}. Какую монету хотите получить?|发送 {0}。您想收到哪种币？|Envías {0}. ¿Qué moneda quieres recibir?|Vous envoyez {0}. Quelle monnaie souhaitez-vous recevoir ?
How much {0}? Tap or type.|Сколько {0}? Выберите или введите сумму.|多少 {0}？请选择或输入金额。|¿Qué cantidad de {0}? Elige o escríbela.|Quel montant en {0} ? Choisissez ou saisissez-le.
Review draft|Проверить черновик|查看草稿|Revisar borrador|Vérifier le brouillon
Check again|Обновить|重新查询|Volver a consultar|Actualiser
{0} → about {1}|{0} → примерно {1}|{0} → 约 {1}|{0} → unos {1}|{0} → environ {1}
Included fee ({0}):|Комиссия включена ({0}):|已含手续费（{0}）：|Comisión incluida ({0}):|Frais inclus ({0}) :
Valid until {0}|Действует до {0}|有效期至 {0}|Válido hasta {0}|Valable jusqu’à {0}
Swap details · Not sent|Детали обмена · Не отправлено|兑换详情 · 未发送|Detalles del cambio · No enviado|Détails de l’échange · Non envoyé
Receive about:|К получению примерно:|预计收到：|Recibes aproximadamente:|Réception estimée :
on {0}|в сети {0}|网络：{0}|en {0}|sur {0}
Receive: {0} on {1}|Получение: {0} в сети {1}|接收：{0}，网络：{1}|Recibes: {0} en {1}|Réception : {0} sur {1}
Price expired. Check again.|Цена устарела. Обновите расчёт.|报价已过期，请重新查询。|Precio caducado. Vuelve a consultar.|Prix expiré. Actualisez.
Recipient on {0}|Получатель в сети {0}|{0} 收款地址|Destinatario en {0}|Destinataire sur {0}
Destination tag:|Метка назначения:|目标标签：|Etiqueta de destino:|Tag de destination :
No deposit address issued. Do not send funds.|Адрес для депозита не выдан. Не отправляйте средства.|尚未提供入金地址。请勿转账。|No se ha emitido una dirección de depósito. No envíes fondos.|Aucune adresse de dépôt fournie. N’envoyez pas de fonds.
Add recipient|Добавить получателя|添加收款人|Añadir destinatario|Ajouter un destinataire
Edit recipient|Изменить получателя|修改收款人|Editar destinatario|Modifier le destinataire
Remove recipient|Удалить получателя|移除收款人|Quitar destinatario|Supprimer le destinataire
Back to draft|Назад к черновику|返回草稿|Volver al borrador|Retour au brouillon
Copy tag|Скопировать метку|复制标签|Copiar etiqueta|Copier le tag
Export Markdown|Экспорт Markdown|导出 Markdown|Exportar Markdown|Exporter en Markdown
Open live status|Открыть статус|查看实时状态|Abrir estado actual|Afficher le statut
Mute alerts|Отключить уведомления|关闭通知|Silenciar avisos|Désactiver les alertes
Enable alerts|Включить уведомления|开启通知|Activar avisos|Activer les alertes
Recipient for {0} on {1}|Получатель {0} в сети {1}|{1} 网络的 {0} 收款人|Destinatario de {0} en {1}|Destinataire de {0} sur {1}
Paste the public address in one message.|Вставьте публичный адрес одним сообщением.|请在一条消息中粘贴公开地址。|Pega la dirección pública en un solo mensaje.|Collez l’adresse publique dans un seul message.
Send the address and optional tag separated by one space.|Отправьте адрес и необязательную метку через пробел.|请发送地址和可选标签，中间用一个空格分隔。|Envía la dirección y la etiqueta opcional separadas por un espacio.|Séparez l’adresse du tag facultatif par une espace.
Format check only. Telegram keeps chat messages. Never send a private key or recovery phrase.|Проверяется только формат. Telegram хранит сообщения. Не отправляйте приватные ключи или фразу восстановления.|仅检查格式。Telegram 会保留聊天记录。切勿发送私钥或助记词。|Solo comprobamos el formato. Telegram guarda el chat. Nunca envíes claves privadas ni frases de recuperación.|Seul le format est vérifié. Telegram conserve les messages. N’envoyez jamais de clé privée ni de phrase de récupération.
Use the public receive address from your wallet on this network.|Используйте публичный адрес кошелька в этой сети.|请输入您在该网络的钱包公开收款地址。|Usa la dirección pública de tu cartera en esta red.|Utilisez l’adresse publique de réception de votre portefeuille sur ce réseau.
Use a destination tag from 0 to 4294967295, or leave it blank.|Введите метку от 0 до 4294967295 или оставьте поле пустым.|请输入 0 至 4294967295 的标签，或留空。|Usa una etiqueta de 0 a 4294967295 o déjala vacía.|Utilisez un tag de 0 à 4294967295 ou laissez le champ vide.
Live price unavailable. Check again shortly.|Цена недоступна. Повторите чуть позже.|暂无实时报价，请稍后重试。|Precio no disponible. Consulta de nuevo en breve.|Prix indisponible. Réessayez sous peu.
Price expired.|Цена устарела.|报价已过期。|El precio ha caducado.|Le prix a expiré.
No swap draft. Use /swap.|Нет черновика. Отправьте /swap.|暂无兑换草稿。发送 /swap。|No hay borrador. Usa /swap.|Aucun brouillon. Utilisez /swap.
No swap to cancel.|Нечего отменять.|没有可取消的兑换。|No hay cambio que cancelar.|Aucun échange à annuler.
Canceled. No coins sent.|Отменено. Средства не отправлены.|已取消，未发送任何资金。|Cancelado. No se enviaron monedas.|Annulé. Aucune monnaie envoyée.
Try /help.|Отправьте /help.|请发送 /help。|Prueba /help.|Essayez /help.
Coinswap commands|Команды Coinswap|Coinswap 命令|Comandos de Coinswap|Commandes Coinswap
/swap — Compare a pair and review an estimate|/swap — рассчитать обмен|/swap — 查看兑换估算|/swap — consultar una estimación|/swap — consulter une estimation
/top — Biggest price moves in 24h|/top — изменение цен за сутки|/top — 24 小时价格变动排行|/top — mayores variaciones en 24 h|/top — principales variations sur 24 h
/status — Check your draft and open live status|/status — посмотреть черновик и статус|/status — 查看草稿和状态|/status — consultar borrador y estado|/status — consulter le brouillon et son statut
/cancel — Stop this swap|/cancel — отменить обмен|/cancel — 取消兑换|/cancel — cancelar el cambio|/cancel — annuler l’échange
Quote shortcuts|Быстрый расчёт|快捷报价|Atajos de cotización|Raccourcis de cotation
Review a draft for its private live-status link. Mute alerts to keep automatic card updates without extra messages. No coins are sent.|Откройте черновик, чтобы получить личную ссылку на статус. Можно отключить уведомления: карточка продолжит обновляться. Средства не отправляются.|查看草稿即可取得专属状态链接。关闭通知后卡片仍会更新。不会发送资金。|Abre el borrador para ver su enlace privado. Puedes silenciar los avisos sin detener las actualizaciones. No se envían fondos.|Ouvrez le brouillon pour obtenir son lien privé. Désactivez les alertes sans arrêter les mises à jour. Aucun fonds n’est envoyé.
Use a 95-character mainnet address or a 106-character integrated address.|Используйте адрес основной сети из 95 знаков или интегрированный из 106.|请使用 95 字符主网地址或 106 字符集成地址。|Usa una dirección de 95 caracteres o una integrada de 106.|Utilisez une adresse de 95 caractères ou une adresse intégrée de 106 caractères.
Use a classic address starting with r. Include a destination tag if the recipient requires one.|Укажите классический адрес на r. Добавьте метку, если получатель её требует.|请使用以 r 开头的经典地址，收款方要求时请填写标签。|Usa una dirección clásica que empiece por r. Incluye la etiqueta si se requiere.|Utilisez une adresse classique commençant par r. Ajoutez le tag si le destinataire l’exige.
Use a TRON (TRC-20) address starting with T.|Укажите адрес TRON (TRC-20) на T.|请使用以 T 开头的 TRON (TRC-20) 地址。|Usa una dirección TRON (TRC-20) que empiece por T.|Utilisez une adresse TRON (TRC-20) commençant par T.
Use a mainnet payment address starting with addr1.|Укажите адрес основной сети на addr1.|请使用以 addr1 开头的主网地址。|Usa una dirección de la red principal que empiece por addr1.|Utilisez une adresse du réseau principal commençant par addr1.
This does not match the supported {0} address format.|Адрес не соответствует формату {0}.|此地址不符合 {0} 格式。|La dirección no coincide con el formato de {0}.|L’adresse ne correspond pas au format {0}.
Send only a classic address and an optional numeric tag.|Отправьте только классический адрес и необязательную числовую метку.|请只发送经典地址和可选数字标签。|Envía solo la dirección clásica y la etiqueta numérica opcional.|Envoyez uniquement l’adresse classique et le tag numérique facultatif.
The estimate expired. You can still edit the recipient.|Расчёт устарел. Получателя всё ещё можно изменить.|估算已过期，仍可修改收款人。|La estimación caducó. Aún puedes editar el destinatario.|L’estimation a expiré. Vous pouvez encore modifier le destinataire.
Try a number like {0}.|Введите число, например {0}.|请输入数字，例如 {0}。|Escribe un número como {0}.|Saisissez un nombre comme {0}.
Estimate expired. Check again first.|Расчёт устарел. Сначала обновите его.|估算已过期，请先刷新。|La estimación caducó. Actualízala primero.|L’estimation a expiré. Actualisez-la d’abord.
Last seen: 1 {0} ≈ {1} before fees|Последний курс: 1 {0} ≈ {1} до комиссии|上次价格：1 {0} ≈ {1}，不含手续费|Último precio: 1 {0} ≈ {1} antes de comisiones|Dernier taux : 1 {0} ≈ {1} avant frais
Draft · {0} → {1}|Черновик · {0} → {1}|草稿 · {0} → {1}|Borrador · {0} → {1}|Brouillon · {0} → {1}
Price unavailable. Tap Check again on the card. No coins sent.|Цена недоступна. Нажмите «Обновить». Средства не отправлены.|暂无报价，请在卡片上重新查询。未发送资金。|Precio no disponible. Pulsa Volver a consultar. No se enviaron fondos.|Prix indisponible. Appuyez sur Actualiser. Aucun fonds envoyé.
A fresh estimate is available. Open your draft to review it.|Доступен новый расчёт. Откройте черновик.|已有新估算，请打开草稿查看。|Hay una nueva estimación. Abre el borrador.|Une nouvelle estimation est disponible. Ouvrez le brouillon.
Your estimate expired. Check again for a new price.|Расчёт устарел. Запросите новую цену.|估算已过期，请重新查询。|Tu estimación caducó. Consulta el nuevo precio.|Votre estimation a expiré. Actualisez le prix.
Your estimate expired and pricing is unavailable. The card will update when pricing returns.|Расчёт устарел, цена недоступна. Карточка обновится, когда цена появится.|估算已过期，暂无价格。恢复报价后卡片会更新。|La estimación caducó y no hay precios. La tarjeta se actualizará cuando vuelvan.|L’estimation a expiré et le prix est indisponible. La carte sera mise à jour à son retour.
This status link is no longer available in this chat. Use /status for your current draft.|Ссылка больше не действует в этом чате. Используйте /status.|此状态链接在当前聊天中已失效，请使用 /status。|Este enlace ya no está disponible en el chat. Usa /status.|Ce lien n’est plus disponible dans cette discussion. Utilisez /status.
No 24h prices right now. Try /top later.|Изменения цен за сутки недоступны. Повторите /top позже.|暂无 24 小时价格数据，请稍后发送 /top。|No hay datos de 24 h. Prueba /top más tarde.|Pas de données sur 24 h. Réessayez /top plus tard.
Biggest moves · 24h|Изменение цен · 24 ч|涨跌排行 · 24 小时|Mayores variaciones · 24 h|Principales variations · 24 h
Market mood:|Настроение рынка:|市场情绪：|Pulso del mercado:|Tendance du marché :
Limited coverage|Мало данных|数据有限|Datos limitados|Données limitées
Rising|Рост|上涨|Al alza|En hausse
Falling|Снижение|下跌|A la baja|En baisse
Mixed|Смешанная динамика|涨跌互现|Mixto|Mitigée
{0} up · {1} down · {2} flat|Рост: {0} · спад: {1} · без изменений: {2}|上涨 {0} · 下跌 {1} · 持平 {2}|{0} suben · {1} bajan · {2} sin cambios|{0} en hausse · {1} en baisse · {2} stables
/top  market moves|/top  обзор рынка|/top  市场行情|/top  mercado|/top  marché
{0} per swap.|{0} за обмен.|每笔兑换 {0}。|{0} por cambio.|{0} par échange.
Too large. Send at most {0}.|Сумма велика. Отправьте не более {0}.|金额过大，最多可发送 {0}。|Importe excesivo. Envía como máximo {0}.|Montant trop élevé. Envoyez au maximum {0}.
Amount too small after the fee.|Сумма слишком мала после комиссии.|扣除手续费后金额太小。|Importe insuficiente tras la comisión.|Montant trop faible après les frais.
Draft closed after 30 minutes of inactivity|Черновик закрыт после 30 минут бездействия|草稿因 30 分钟无操作而关闭|Borrador cerrado tras 30 minutos de inactividad|Brouillon fermé après 30 minutes d’inactivité
Draft canceled|Черновик отменён|草稿已取消|Borrador cancelado|Brouillon annulé
Tracking ended. No coins were sent.|Отслеживание завершено. Средства не отправлены.|跟踪已结束，未发送资金。|Seguimiento terminado. No se enviaron fondos.|Suivi terminé. Aucun fonds envoyé.
Use /swap to start.|Для начала отправьте /swap.|发送 /swap 开始。|Usa /swap para empezar.|Utilisez /swap pour commencer.
Try /swap 1 SOL USDC|Попробуйте /swap 1 SOL USDC|试试 /swap 1 SOL USDC|Prueba /swap 1 SOL USDC|Essayez /swap 1 SOL USDC
Tap a button on the card, or send /start.|Нажмите кнопку на карточке или отправьте /start.|请点击卡片上的按钮或发送 /start。|Pulsa un botón en la tarjeta o envía /start.|Appuyez sur un bouton de la carte ou envoyez /start.
No funds were sent.|Средства не отправлены.|未发送任何资金。|No se enviaron fondos.|Aucun fonds envoyé.`;

const index = { ru: 1, zh: 2, es: 3, fr: 4 };
const fixed = new Map(),
  templates = [];
for (const line of rows.split('\n')) {
  const words = line.split('|');
  if (words.length !== 5) throw new Error('Invalid language catalog');
  if (!words[0].includes('{')) fixed.set(words[0], words);
  else
    templates.push([
      new RegExp(
        '^' +
          words[0]
            .split(/\{\d\}/)
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('(.+?)') +
          '$',
        'u',
      ),
      words,
    ]);
}
const marker = /^(\s*(?:\p{Extended_Pictographic}\uFE0F?\s+)?)(.*?)(\s*)$/su;
export function translate(text, locale) {
  if (!Object.hasOwn(index, locale) || typeof text !== 'string') return text;
  return text
    .split('\n')
    .map((line) => {
      const [, before, key, after] = line.match(marker);
      const i = index[locale];
      if (fixed.has(key)) return before + fixed.get(key)[i] + after;
      for (const [pattern, words] of templates) {
        const match = key.match(pattern);
        if (match)
          return (
            before +
            words[i].replace(/\{(\d)\}/g, (_, n) => {
              const value = match[Number(n) + 1];
              // Nested phrases are confined to the status and timing templates; never reinterpret user data.
              return ['Order {0} · {1}', 'Confirms in {0}.'].includes(words[0]) ? translate(value, locale) : value;
            }) +
            after
          );
      }
      return line;
    })
    .join('\n');
}
