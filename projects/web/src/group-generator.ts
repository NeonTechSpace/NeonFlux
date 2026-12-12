import { useEffect, useState } from "react"
import { registerLiveCacheCleaner } from "./live-query"

type Destination = "voice" | "lfg"
type Scope = { userId?: string | undefined; remote: { serverId: string } }
type Selection = { scope: string; destination: Destination; channelId?: string | undefined }

// Carry only the explicit selection across one navigation. The group form owns its normal draft.
let pending: Selection | undefined
registerLiveCacheCleaner(() => {
    pending = undefined
})
const key = (scope: Scope) => JSON.stringify([scope.userId, scope.remote.serverId])
export function selectGenerator(scope: Scope, destination: Destination, channelId?: string) {
    pending = { scope: key(scope), destination, channelId }
}
export function useGeneratorSelection(scope: Scope, destination: Destination) {
    const [selection] = useState(() => pending)
    useEffect(() => {
        if (selection === pending) pending = undefined
    }, [selection])
    return selection?.destination === destination && selection.scope === key(scope) ? selection : undefined
}
