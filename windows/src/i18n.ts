import shared from './shared-strings.json';

const ownStrings = {
  save: ['Save', '保存', '保存', 'Guardar', 'Speichern', '저장', '儲存'],
  resetGeneral: ['Reset Open Mode and Auto-Reload', '重置打开模式和自动重新载入', '開くモードと自動再読み込みをリセット', 'Restablecer modo de apertura y recarga automática', 'Öffnungsmodus und automatisches Neuladen zurücksetzen', '열기 모드 및 자동 새로고침 초기화', '重置開啟模式和自動重新載入'],
  saveAs: ['Save As…', '另存为…', '別名で保存…', 'Guardar como…', 'Speichern unter…', '다른 이름으로 저장…', '另存為…'],
  untitled: ['Untitled', '未命名', '名称未設定', 'Sin título', 'Unbenannt', '제목 없음', '未命名'],
  copyName: ['{0} copy', '{0} 副本', '{0} のコピー', 'copia de {0}', '{0} Kopie', '{0} 사본', '{0} 副本'],
  new_window_failed: ['The new window could not be opened.', '无法打开新窗口。', '新しいウインドウを開けませんでした。', 'No se pudo abrir la ventana nueva.', 'Das neue Fenster konnte nicht geöffnet werden.', '새 윈도우를 열 수 없습니다.', '無法開啟新視窗。'],
  words: ['{0} words', '{0} 字', '{0} 語', '{0} palabras', '{0} Wörter', '{0} 단어', '{0} 字'],
  wordsOne: ['1 word', '1 字', '1 語', '1 palabra', '1 Wort', '1 단어', '1 字'],
  readingTime: ['{0} min read', '约 {0} 分钟', '約 {0} 分', '{0} min de lectura', '{0} Min. Lesezeit', '약 {0}분', '約 {0} 分鐘'],
  readOnly: ['Read-only', '只读', '読み取り専用', 'Solo lectura', 'Schreibgeschützt', '읽기 전용', '只讀'],
  readOnlyReason: ['This file is read-only and can\'t be edited.', '此文件为只读，无法编辑。', 'このファイルは読み取り専用のため編集できません。', 'Este archivo es de solo lectura y no se puede editar.', 'Diese Datei ist schreibgeschützt und kann nicht bearbeitet werden.', '이 파일은 읽기 전용이라 편집할 수 없습니다.', '此檔案為只讀，無法編輯。'],
  unsaved: ['Save the changes to this document?', '要保存对此文稿的修改吗？', 'この書類への変更を保存しますか？', '¿Guardar los cambios en este documento?', 'Änderungen an diesem Dokument speichern?', '이 문서의 변경 사항을 저장할까요?', '要儲存對此文稿的修改嗎？'],
  blocksShutdown: ['A document has unsaved changes.', '有尚未保存的修改。', '保存していない変更があります。', 'Hay un documento con cambios sin guardar.', 'Ein Dokument hat ungespeicherte Änderungen.', '저장하지 않은 변경 사항이 있습니다.', '有尚未儲存的修改。'],
  discard: ['Don’t save', '不保存', '保存しない', 'No guardar', 'Nicht speichern', '저장 안 함', '不儲存'],
  replaceExisting: ['Replace this file?', '替换此文件？', 'このファイルを置き換えますか？', '¿Reemplazar este archivo?', 'Diese Datei ersetzen?', '이 파일을 바꾸시겠습니까?', '取代這個檔案？'],
  cannot_coordinate: ['This file cannot be safely replaced. Use Save As to keep your edits.', '无法安全替换此文件。请用“另存为”保留编辑。', 'このファイルは安全に置き換えられません。編集内容は「別名で保存」で保存してください。', 'Este archivo no se puede reemplazar de forma segura. Usa «Guardar como» para conservar tus cambios.', 'Diese Datei lässt sich nicht sicher ersetzen. Verwende „Speichern unter“, um deine Änderungen zu behalten.', '이 파일을 안전하게 바꿀 수 없습니다. 변경 사항을 보관하려면 ‘다른 이름으로 저장’을 사용하세요.', '無法安全取代這個檔案。請用「另存為」保留編輯。'],
  overwrite: ['Overwrite', '覆盖', '上書き', 'Sobrescribir', 'Überschreiben', '덮어쓰기', '覆蓋'],
  reload: ['Reload from disk', '重新载入磁盘版本', 'ディスクから再読み込み', 'Recargar desde el disco', 'Vom Datenträger neu laden', '디스크에서 다시 불러오기', '重新載入磁碟版本'],
  keep: ['Keep my changes', '保留我的修改', '自分の変更を保持', 'Mantener mis cambios', 'Meine Änderungen behalten', '내 변경 유지', '保留我的修改'],
  changed: ['The file was changed outside quikan.', '文件已在 quikan 之外被修改。', 'ファイルは quikan の外で変更されました。', 'El archivo cambió fuera de quikan.', 'Die Datei wurde außerhalb von quikan geändert.', 'quikan 밖에서 파일이 바뀌었습니다.', '檔案已在 quikan 之外被修改。'],
  conflict: ['The file on disk changed or was removed since it was read.', '磁盘上的文件在读取后被修改或删除了。', '読み込み後にディスク上のファイルが変更または削除されました。', 'El archivo en disco cambió o se eliminó desde que se leyó.', 'Die Datei auf dem Datenträger wurde seit dem Einlesen geändert oder entfernt.', '읽은 뒤 디스크의 파일이 바뀌었거나 삭제되었습니다.', '磁碟上的檔案在讀取後被修改或刪除了。'],
  // {0} and {1} are the buttons beside it.
  changedChoices: ['“{0}” drops your unsaved changes. After “{1}”, saving asks again.', '“{0}”会丢弃你未保存的修改。选择“{1}”后，保存时会再次询问。', '「{0}」を選ぶと未保存の変更は破棄されます。「{1}」を選ぶと、保存時にもう一度確認します。', '«{0}» descarta los cambios sin guardar. Con «{1}», se volverá a preguntar al guardar.', '„{0}“ verwirft die nicht gespeicherten Änderungen. Nach „{1}“ wird beim Speichern erneut gefragt.', '‘{0}’: 저장하지 않은 변경 사항을 버립니다. ‘{1}’: 저장할 때 다시 묻습니다.', '「{0}」會捨棄你未儲存的修改。選擇「{1}」後，儲存時會再次詢問。'],
  conflictChoices: ['“{0}” replaces the file on disk with your version. “{1}” keeps both.', '“{0}”会用你的版本替换磁盘上的文件。“{1}”会保留两份。', '「{0}」はディスク上のファイルを自分の版で置き換えます。「{1}」なら両方が残ります。', '«{0}» reemplaza el archivo en disco por tu versión. «{1}» conserva ambos.', '„{0}“ ersetzt die Datei auf dem Datenträger durch Ihre Version. „{1}“ behält beide.', '‘{0}’: 디스크의 파일을 내 버전으로 바꿉니다. ‘{1}’: 둘 다 남깁니다.', '「{0}」會用你的版本取代磁碟上的檔案。「{1}」會保留兩份。'],
  read_only: ['The file is read-only.', '文件是只读的。', 'ファイルは読み取り専用です。', 'El archivo es de solo lectura.', 'Die Datei ist schreibgeschützt.', '파일이 읽기 전용입니다.', '檔案是唯讀的。'],
  folder_denies_new_files: ['The folder does not allow new files, which saving needs. Use Save As to save in another folder.', '该文件夹不允许新建文件，而保存需要新建文件。请用“另存为”保存到其他文件夹。', 'このフォルダーには新しいファイルを作成できないため、保存できません。「別名で保存」で別のフォルダーに保存してください。', 'La carpeta no permite crear archivos, algo necesario para guardar. Usa «Guardar como» para guardar en otra carpeta.', 'Der Ordner lässt keine neuen Dateien zu, die zum Speichern nötig sind. Mit „Speichern unter“ in einem anderen Ordner sichern.', '이 폴더에는 새 파일을 만들 수 없어 저장할 수 없습니다. ‘다른 이름으로 저장’으로 다른 폴더에 저장하세요.', '此資料夾不允許新增檔案，而儲存需要新增檔案。請用「另存為」儲存到其他資料夾。'],
  not_utf8: ['The file is not UTF-8 text.', '文件不是 UTF-8 文本。', 'UTF-8 テキストではありません。', 'El archivo no es texto UTF-8.', 'Die Datei ist kein UTF-8-Text.', 'UTF-8 텍스트가 아닙니다.', '檔案不是 UTF-8 文字。'],
  renderFailed: ['The preview could not be drawn.', '预览渲染失败。', 'プレビューを描画できませんでした。', 'No se pudo dibujar la vista previa.', 'Die Vorschau konnte nicht gezeichnet werden.', '미리보기를 그리지 못했습니다.', '預覽渲染失敗。'],
  previewCrashed: ['The preview keeps crashing on this document.', '预览在显示此文稿时反复崩溃。', 'この書類のプレビューが繰り返しクラッシュします。', 'La vista previa falla una y otra vez con este documento.', 'Die Vorschau stürzt bei diesem Dokument immer wieder ab.', '이 문서에서 미리보기가 계속 비정상 종료됩니다.', '預覽在顯示此文稿時反覆當機。'],

  noMatches: ['No Matches', '无匹配', '一致なし', 'Sin coincidencias', 'Keine Treffer', '일치 항목 없음', '無匹配'],
  replaceWith: ['Replace With', '替换为', '置換後', 'Reemplazar por', 'Ersetzen durch', '바꿀 내용', '取代為'],

  newFile: ['New File', '新建文件', '新規ファイル', 'Nuevo archivo', 'Neue Datei', '새 파일', '新建檔案'],
  openFolder: ['Open Folder…', '打开文件夹…', 'フォルダーを開く…', 'Abrir carpeta…', 'Ordner öffnen…', '폴더 열기…', '開啟資料夾…'],
  closeFolder: ['Close Folder', '关闭文件夹', 'フォルダーを閉じる', 'Cerrar carpeta', 'Ordner schließen', '폴더 닫기', '關閉資料夾'],
  emptyFolder: ['No Markdown files in this folder', '这个文件夹里没有 Markdown 文件', 'このフォルダーに Markdown ファイルはありません', 'Esta carpeta no tiene archivos Markdown', 'Keine Markdown-Dateien in diesem Ordner', '이 폴더에 Markdown 파일이 없습니다', '這個資料夾裡沒有 Markdown 檔案'],
  recentFiles: ['Recent files', '最近的文件', '最近のファイル', 'Archivos recientes', 'Zuletzt geöffnete Dateien', '최근 파일', '最近的檔案'],
  openRecent: ['Open Recent', '打开最近的文件', '最近のファイルを開く', 'Abrir reciente', 'Zuletzt geöffnete Datei öffnen', '최근 파일 열기', '開啟最近的檔案'],
  openRecentFolder: ['Open Recent Folder', '打开最近的文件夹', '最近のフォルダーを開く', 'Abrir carpeta reciente', 'Zuletzt geöffneten Ordner öffnen', '최근 폴더 열기', '開啟最近的資料夾'],
  clearRecentFiles: ['Clear Recent Files', '清除最近文件列表', '最近のファイルの一覧を消去', 'Borrar la lista de archivos recientes', 'Liste der letzten Dateien löschen', '최근 파일 목록 지우기', '清除最近檔案清單'],
  recentFolders: ['Recent folders', '最近的文件夹', '最近のフォルダー', 'Carpetas recientes', 'Zuletzt geöffnete Ordner', '최근 폴더', '最近的資料夾'],
  goBack: ['Back', '后退', '戻る', 'Atrás', 'Zurück', '뒤로', '上一頁'],
  goForward: ['Forward', '前进', '進む', 'Adelante', 'Vorwärts', '앞으로', '下一頁'],
  quickOpen: ['Go to File', '快速打开文件', 'ファイルへ移動', 'Ir al archivo', 'Gehe zu Datei', '파일로 이동', '快速開啟檔案'],
  searchFolder: ['Search in folder', '在文件夹中搜索', 'フォルダー内を検索', 'Buscar en la carpeta', 'Im Ordner suchen', '폴더에서 검색', '在資料夾中搜尋'],
  // {0} is searchHits or its singular, {1} is searchFiles or its singular.
  searchSummary: ['{0} in {1}', '在 {1}中有 {0}', '{1}に {0}', '{0} en {1}', '{0} in {1}', '{1}에서 {0}', '在 {1}中有 {0}'],
  searchHits: ['{0} matches', '{0} 个匹配', '{0} 件', '{0} coincidencias', '{0} Treffer', '{0}개 일치', '{0} 個匹配'],
  searchHitsOne: ['1 match', '1 个匹配', '1 件', '1 coincidencia', '1 Treffer', '1개 일치', '1 個匹配'],
  searchFiles: ['{0} files', '{0} 个文件', '{0} ファイル', '{0} archivos', '{0} Dateien', '{0}개 파일', '{0} 個檔案'],
  searchFilesOne: ['1 file', '1 个文件', '1 ファイル', '1 archivo', '1 Datei', '1개 파일', '1 個檔案'],

  open_folder_failed: ['The folder could not be opened.', '无法打开文件夹。', 'フォルダーを開けませんでした。', 'No se pudo abrir la carpeta.', 'Der Ordner konnte nicht geöffnet werden.', '폴더를 열 수 없습니다.', '無法開啟資料夾。'],
  no_folder: ['No folder is open.', '没有打开的文件夹。', '開いているフォルダーがありません。', 'No hay ninguna carpeta abierta.', 'Es ist kein Ordner geöffnet.', '열린 폴더가 없습니다.', '沒有開啟的資料夾。'],
  outside_folder: ['That path is outside the open folder.', '该路径不在打开的文件夹内。', 'そのパスは開いているフォルダーの外にあります。', 'Esa ruta está fuera de la carpeta abierta.', 'Dieser Pfad liegt außerhalb des geöffneten Ordners.', '그 경로는 열린 폴더 밖에 있습니다.', '該路徑不在開啟的資料夾內。'],
  not_a_folder: ['That is not a folder.', '那不是文件夹。', 'それはフォルダーではありません。', 'Eso no es una carpeta.', 'Das ist kein Ordner.', '폴더가 아닙니다.', '那不是資料夾。'],
  unreadable_folder: ['The folder cannot be read.', '无法读取该文件夹。', 'フォルダーを読み取れません。', 'No se puede leer la carpeta.', 'Der Ordner kann nicht gelesen werden.', '폴더를 읽을 수 없습니다.', '無法讀取該資料夾。'],
  not_a_readable_file: ['That file cannot be shown.', '无法显示该文件。', 'そのファイルは表示できません。', 'No se puede mostrar ese archivo.', 'Diese Datei kann nicht angezeigt werden.', '그 파일은 표시할 수 없습니다.', '無法顯示該檔案。'],

  noHeadings: ['No headings found', '没有找到标题', '見出しがありません', 'No se encontraron encabezados', 'Keine Überschriften gefunden', '제목을 찾을 수 없습니다', '沒有找到標題'],

  settings: ['Settings…', '设置…', '設定…', 'Ajustes…', 'Einstellungen…', '설정…', '設定…'],
  system: ['System', '跟随系统', 'システム', 'Sistema', 'System', '시스템', '跟隨系統'],
  reopenLast: ['Reopen the last document on launch', '启动时重新打开上次的文档', '起動時に前回の書類をもう一度開く', 'Reabrir el último documento al iniciar', 'Beim Start das letzte Dokument wieder öffnen', '실행할 때 지난번 문서 다시 열기', '啟動時重新開啟上次的文件'],
  target_missing: ['The file or folder to open does not exist.', '要打开的文件或文件夹不存在。', '開こうとしたファイルまたはフォルダーが存在しません。', 'El archivo o la carpeta que se iba a abrir no existe.', 'Die zu öffnende Datei oder der Ordner ist nicht vorhanden.', '열려는 파일 또는 폴더가 없습니다.', '要開啟的檔案或資料夾不存在。'],
  defaultApps: ['Choose the default app in Windows…', '在 Windows 中选择默认应用…', 'Windows で既定のアプリを選択…', 'Elegir la aplicación predeterminada en Windows…', 'Standard-App in Windows wählen…', 'Windows에서 기본 앱 선택…', '在 Windows 中選擇預設應用程式…'],
  releases: ['Releases', '版本发布页', 'リリース一覧', 'Versiones publicadas', 'Veröffentlichungen', '릴리스 목록', '版本發佈頁'],
  open_page_failed: ['Could not open the page.', '无法打开该页面。', 'ページを開けませんでした。', 'No se pudo abrir la página.', 'Die Seite konnte nicht geöffnet werden.', '페이지를 열 수 없습니다.', '無法開啟該頁面。'],
  name_taken: ['An item with that name already exists there.', '该位置已有同名项目。', 'その場所には同じ名前の項目がすでにあります。', 'Ya existe un elemento con ese nombre en esa ubicación.', 'Dort ist bereits ein Objekt mit diesem Namen vorhanden.', '해당 위치에 같은 이름의 항목이 이미 있습니다.', '該位置已有同名項目。'],
  move_failed: ['The file could not be renamed or moved.', '无法重命名或移动该文件。', 'ファイルの名前変更または移動ができませんでした。', 'No se pudo cambiar el nombre del archivo ni moverlo.', 'Die Datei konnte nicht umbenannt oder bewegt werden.', '파일 이름을 바꾸거나 이동할 수 없습니다.', '無法重新命名或移動該檔案。'],
  resizeSidebar: ['Resize the sidebar', '调整侧栏宽度', 'サイドバーの幅を変更', 'Cambiar el ancho de la barra lateral', 'Breite der Seitenleiste ändern', '사이드바 너비 조절', '調整側邊欄寬度'],
  resizeEditor: ['Resize the editor', '调整编辑器宽度', 'エディタの幅を変更', 'Cambiar el ancho del editor', 'Breite des Editors ändern', '편집기 너비 조절', '調整編輯器寬度'],
  monospacedFonts: ['Monospaced', '等宽字体', '等幅フォント', 'Monoespaciadas', 'Festbreite', '고정폭 글꼴', '等寬字型'],
  otherFonts: ['Other fonts', '其他字体', 'その他のフォント', 'Otras fuentes', 'Andere Schriften', '기타 글꼴', '其他字型'],
  restartNote: ['Takes effect after you restart quikan.', '重启 quikan 后生效。', 'quikan の再起動後に反映されます。', 'Se aplica al reiniciar quikan.', 'Wird nach dem Neustart von quikan wirksam.', 'quikan을 다시 시작하면 적용됩니다.', '重啟 quikan 後生效。'],
  autoReload: ['Auto-reload file when changed on disk', '文件在磁盘上变化时自动重新载入', 'ディスク上の変更を自動で再読み込み', 'Recargar el archivo cuando cambie en disco', 'Datei bei Änderung auf dem Datenträger neu laden', '디스크에서 파일이 바뀌면 자동으로 다시 불러오기', '檔案在磁碟上變化時自動重新載入'],
  nextChange: ['Next Change', '下一处改动', '次の変更', 'Cambio siguiente', 'Nächste Änderung', '다음 변경', '下一處變更'],
  previousChange: ['Previous Change', '上一处改动', '前の変更', 'Cambio anterior', 'Vorherige Änderung', '이전 변경', '上一處變更'],
  markRead: ['Mark as Read', '标为已读', '既読にする', 'Marcar como leído', 'Als gelesen markieren', '읽음으로 표시', '標為已讀'],
  trackChanges: ['Mark what changed since you last read a file', '标出上次阅读后的改动', '前回読んだ後の変更箇所に印を付ける', 'Marcar lo que ha cambiado desde la última lectura', 'Änderungen seit dem letzten Lesen markieren', '마지막으로 읽은 뒤 변경된 부분 표시', '標出上次閱讀後的變更'],
  trackChangesNote: ['Keeps a copy of the last 200 files you read, on this computer only, even after you delete a file. Turning this off deletes the copies.', '会在本机保存最近读过的 200 个文件的副本，不会上传。删除原文件后，副本仍会保留。关闭后副本会被删除。', '最近読んだ 200 個のファイルのコピーを、このコンピューター内にだけ保存します。元のファイルを削除してもコピーは残ります。オフにするとコピーは削除されます。', 'Guarda una copia de los últimos 200 archivos leídos, solo en este equipo, aunque borres el archivo original. Al desactivarlo, las copias se eliminan.', 'Speichert Kopien der 200 zuletzt gelesenen Dateien, nur auf diesem Computer, auch wenn die Datei selbst gelöscht wird. Beim Ausschalten werden die Kopien gelöscht.', '최근에 읽은 파일 200개의 사본을 이 컴퓨터에만 보관합니다. 원본 파일을 삭제해도 사본은 남습니다. 끄면 사본이 삭제됩니다.', '會在本機保存最近讀過的 200 個檔案的副本，不會上傳。刪除原檔案後，副本仍會保留。關閉後副本會被刪除。'],
  fontSize: ['Size', '字号', 'サイズ', 'Tamaño', 'Größe', '크기', '字號'],
  fonts: ['Fonts', '字体', 'フォント', 'Fuentes', 'Schriften', '글꼴', '字型'],
  mathBrackets: ['Treat \\( \\) and \\[ \\] as math delimiters', '将 \\( \\) 与 \\[ \\] 视为数学定界符', '\\( \\) と \\[ \\] を数式の区切りとして扱う', 'Tratar \\( \\) y \\[ \\] como delimitadores de matemáticas', '\\( \\) und \\[ \\] als Mathe-Begrenzer behandeln', '\\( \\) 와 \\[ \\] 를 수식 구분자로 처리', '將 \\( \\) 與 \\[ \\] 視為數學定界符'],
  mathBracketsNote: ['Paired delimiters are shown as math, not brackets.', '成对的定界符会显示为公式，而不是括号。', '対になった区切りは括弧ではなく数式として表示されます。', 'Los delimitadores emparejados se muestran como matemáticas, no como corchetes.', 'Paarweise Begrenzer werden als Formel statt als Klammern angezeigt.', '짝을 이룬 구분자는 괄호가 아니라 수식으로 표시됩니다.', '成對的定界符會顯示為公式，而不是括號。'],

  appMenu: ['Menu', '菜单', 'メニュー', 'Menú', 'Menü', '메뉴', '選單'],
  commandPalette: ['Command Palette', '命令面板', 'コマンドパレット', 'Paleta de comandos', 'Befehlspalette', '명령 팔레트', '命令面板'],
  toggleEditor: ['Toggle Editor Mode', '切换编辑模式', '編集モードを切り替え', 'Alternar modo edición', 'Editiermodus umschalten', '편집 모드 전환', '切換編輯模式'],
  showPreview: ['Preview hidden, window too narrow. Show it', '窗口太窄，预览已隐藏。显示预览', '幅が狭いためプレビューは非表示です。表示する', 'Vista previa oculta: ventana estrecha. Mostrar', 'Vorschau ausgeblendet, Fenster zu schmal. Anzeigen', '창이 좁아 미리보기를 숨겼습니다. 표시', '視窗太窄，預覽已隱藏。顯示預覽'],
  toggleSidebar: ['Toggle Sidebar', '切换侧边栏', 'サイドバーを切り替え', 'Alternar barra lateral', 'Seitenleiste umschalten', '사이드바 전환', '切換側邊欄'],
  pdf_failed: ['The PDF could not be made. Nothing was saved.', '无法生成 PDF。没有保存任何文件。', 'PDF を作成できませんでした。何も保存されていません。', 'No se pudo crear el PDF. No se guardó nada.', 'Das PDF konnte nicht erstellt werden. Nichts wurde gespeichert.', 'PDF를 만들 수 없습니다. 저장된 파일이 없습니다.', '無法產生 PDF。沒有儲存任何檔案。'],
  exported: ['Exported to {0}.', '已导出到 {0}。', '{0} に書き出しました。', 'Se exportó a {0}.', 'Nach {0} exportiert.', '{0}(으)로 내보냈습니다.', '已匯出到 {0}。'],
  exportMissing: ['Some images or media could not be embedded in the export: {0}', '部分图片或媒体无法嵌入导出文件：{0}', '一部の画像やメディアは書き出しに埋め込めませんでした：{0}', 'Algunas imágenes o multimedia no se pudieron incrustar en la exportación: {0}', 'Einige Bilder oder Medien konnten nicht in den Export eingebettet werden: {0}', '일부 이미지나 미디어를 내보내기에 포함하지 못했습니다: {0}', '部分圖片或媒體無法嵌入匯出檔案：{0}'],
  showInFolder: ['Show in Folder', '在文件夹中显示', 'フォルダーに表示', 'Mostrar en la carpeta', 'Im Ordner anzeigen', '폴더에서 보기', '在資料夾中顯示'],
  openAfterSaveQuestion: ['Finish the save question, then open the file again.', '请先处理保存提示，再重新打开文件。', '保存の確認を終えてから、ファイルを開き直してください。', 'Responde a la pregunta de guardado y vuelve a abrir el archivo.', 'Beantworte die Speicherabfrage und öffne die Datei danach erneut.', '저장 확인을 마친 뒤 파일을 다시 여세요.', '請先處理儲存提示，再重新開啟檔案。'],
  exportPreviewRestarted: ['The preview was interrupted. Try exporting or printing again.', '预览已中断，请重新导出或打印。', 'プレビューが中断されました。書き出すか印刷し直してください。', 'La vista previa se interrumpió. Vuelve a exportar o imprimir.', 'Die Vorschau wurde unterbrochen. Starte Export oder Druck erneut.', '미리 보기가 중단되었습니다. 다시 내보내거나 인쇄하세요.', '預覽已中斷，請重新匯出或列印。'],
  exportChanged: ['The document changed during export. Try again.', '导出期间文档已变化，请重试。', '書き出し中に文書が変更されました。もう一度お試しください。', 'El documento cambió durante la exportación. Inténtalo de nuevo.', 'Das Dokument hat sich beim Export geändert. Versuche es erneut.', '내보내는 동안 문서가 변경되었습니다. 다시 시도하세요.', '匯出期間文件已變更，請重試。'],
  exportTimedOut: ['The export took too long and was stopped. Nothing was saved.', '导出耗时过长，已停止。没有保存任何文件。', '書き出しに時間がかかりすぎたため中止しました。何も保存されていません。', 'La exportación tardó demasiado y se detuvo. No se guardó nada.', 'Der Export hat zu lange gedauert und wurde abgebrochen. Es wurde nichts gespeichert.', '내보내기가 너무 오래 걸려 중단했습니다. 저장된 파일이 없습니다.', '匯出耗時過長，已停止。沒有儲存任何檔案。'],
  printDocument: ['Print…', '打印…', '印刷…', 'Imprimir…', 'Drucken…', '인쇄…', '列印…'],
  increaseFont: ['Increase Font Size', '增大字号', 'フォントを大きく', 'Aumentar tamaño de fuente', 'Schrift vergrößern', '글자 크기 키우기', '增大字號'],
  decreaseFont: ['Decrease Font Size', '减小字号', 'フォントを小さく', 'Reducir tamaño de fuente', 'Schrift verkleinern', '글자 크기 줄이기', '減小字號'],
  resetFont: ['Reset Font Size', '重置字号', 'フォントサイズを戻す', 'Restablecer tamaño de fuente', 'Schriftgröße zurücksetzen', '글자 크기 초기화', '重置字號'],

} as const;

// The strings both apps have, word for word. `scripts/check-strings.js` compares
// them with the Mac app's own files.
const sharedStrings = Object.fromEntries(Object.entries(shared).map(([key, { text }]) => [key, text])) as
  Record<keyof typeof shared, string[]>;
const strings = { ...sharedStrings, ...ownStrings };

export type Key = keyof typeof strings;

function chosenLanguage(): string | null {
  try {
    const chosen = localStorage.getItem('language');
    return chosen && chosen !== 'system' ? chosen : null;
  } catch {
    return null;
  }
}

// Chosen once per load: a running window keeps it until reloaded.
const language = chosenLanguage() ?? navigator.language;
// Column order of every row: English, 简体中文, 日本語, Español, Deutsch, 한국어, 繁體中文.

/** True for the bare code or one of its regional forms ("ko", "ko-KR"). */
const isLanguage = (code: string, language: string) => code === language || code.startsWith(`${language}-`);

export function columnFor(language: string): number {
  const code = language.toLowerCase();
  // Traditional Chinese has its own column, so it is checked before Chinese.
  if (/^zh-(hant|tw|hk|mo)(-|$)/.test(code)) return 6;
  if (isLanguage(code, 'zh')) return 1;
  if (isLanguage(code, 'ja')) return 2;
  if (isLanguage(code, 'es')) return 3;
  if (isLanguage(code, 'de')) return 4;
  if (isLanguage(code, 'ko')) return 5;
  return 0;
}

const column = columnFor(language);

/** Simplified or Traditional: the help page exists in English and Chinese. */
export const readsChinese = column === 1 || column === 6;

export const english = (key: Key) => strings[key][0];

export function t(key: Key, ...args: (string | number)[]): string {
  // A row shorter than the language list falls back to English rather than "undefined".
  const text = strings[key][column] ?? strings[key][0];
  return args.reduce<string>((out, arg, i) => out.replace(`{${i}}`, () => String(arg)), text);
}

/** A Rust error code, or the OS message when it is not one of ours. */
export function errorText(error: unknown): string {
  const code = String(error);
  return code in strings ? t(code as Key) : code;
}

// The phrases of CodeMirror's "Go to line" dialog (Ctrl+Alt+G), keyed by English; same column order as above.
const dialog = [
  ['close', '关闭', '閉じる', 'cerrar', 'schließen', '닫기', '關閉'],
  ['Go to line', '跳转到行', '指定行へ移動', 'Ir a la línea', 'Gehe zu Zeile', '줄로 이동', '跳到行數'],
  ['go', '跳转', '移動', 'ir', 'los', '이동', '前往'],
];

export function editorPhrases(): Record<string, string> {
  return column === 0 ? {} : Object.fromEntries(dialog.map((row) => [row[0], row[column] ?? row[0]]));
}
