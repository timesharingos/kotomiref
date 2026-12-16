const { app, BrowserWindow, Menu } = require("electron")
const path = require("path")

// Allow automated tests (or portable runs) to isolate Electron's userData
// directory, which also contains config.json.
if (process.env.KOTOMIREF_USER_DATA) {
    app.setPath("userData", path.resolve(process.env.KOTOMIREF_USER_DATA))
}

const log = require('electron-log');
log.info('App starting...');

function loadWindow(mainWin, env){
    if(app.isPackaged){
        mainWin.loadFile("./dist/index.html")
    } else if(env == "dev"){
        mainWin.loadURL("http://localhost:5173")
        mainWin.webContents.openDevTools()
    } else if(env == "prod") {
        mainWin.loadFile(path.join(__dirname, "../dist/index.html"))
    } else if(app.isPackage){
        console.log("illegal type")
        app.quit()
    }
}

function createWindow(){
    const mainWin = new BrowserWindow({
        width: 1200,
        height: 800,
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs")
        }
    })
    Menu.setApplicationMenu(null)
    loadWindow(mainWin, process.env.NODE_ENV ?? "dev")
}

app.whenReady().then(() => {
    // Import these after app is ready to avoid circular dependency issues
    const { registerAllHandlers } = require("./api/index.cjs")

    // Only initialize auto-updater in production
    if (app.isPackaged) {
        const { autoUpdater } = require("electron-updater")
        autoUpdater.logger = log
        autoUpdater.logger.transports.file.level = 'info'

        autoUpdater.on('checking-for-update', () => {
          log.info('Checking for update...');
        })
        autoUpdater.on('update-available', (info) => {
          log.info('Update available.');
        })
        autoUpdater.on('update-not-available', (info) => {
          log.info('Update not available.');
        })
        autoUpdater.on('error', (err) => {
          log.info('Error in auto-updater. ' + err);
        })
        autoUpdater.on('download-progress', (progressObj) => {
          let log_message = "Download speed: " + progressObj.bytesPerSecond;
          log_message = log_message + ' - Downloaded ' + progressObj.percent + '%';
          log_message = log_message + ' (' + progressObj.transferred + "/" + progressObj.total + ')';
          log.info(log_message);
        })
        autoUpdater.on('update-downloaded', (info) => {
          log.info('Update downloaded');
        })
    }

    // Register all IPC handlers
    registerAllHandlers(createWindow)
    createWindow()

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow()
        }
    })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
