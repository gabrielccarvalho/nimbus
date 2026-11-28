import { api } from "./browser"
import { bridgePage } from "./page-bridge"

bridgePage(window, (message) => api.runtime.sendMessage(message))
