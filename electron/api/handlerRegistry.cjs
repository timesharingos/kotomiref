const handlers = new Map()

/**
 * Register an IPC handler and keep a main-process reference so the optional
 * external API can reuse the exact same business operation later. The wrapper
 * is intentionally limited to handlers that do not depend on the IPC event.
 */
function registerIpcHandler(channel, handler) {
    const { ipcMain } = require("electron")
    handlers.set(channel, handler)
    ipcMain.handle(channel, handler)
}

function invokeIpcHandler(channel, ...args) {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`IPC handler is not registered: ${channel}`)
    return handler({ sender: null, senderFrame: null }, ...args)
}

function hasIpcHandler(channel) {
    return handlers.has(channel)
}

module.exports = {
    registerIpcHandler,
    invokeIpcHandler,
    hasIpcHandler,
}
