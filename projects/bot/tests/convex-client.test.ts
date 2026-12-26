import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import test from "node:test"
import { convexBackendClient } from "../src/convex-client.ts"

/** One text frame of a server, which stays unmasked */
function frame(text: string) {
    const body = Buffer.from(text)
    const head =
        body.length < 126
            ? Buffer.from([0x81, body.length])
            : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
    return Buffer.concat([head, body])
}
/** Calls back with each complete text frame of a client, which are all masked, and answers its goodbye by closing */
function readFrames(socket: Duplex, receive: (text: string) => void) {
    let pending = Buffer.alloc(0)
    socket.on("data", (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk])
        while (pending.length >= 2) {
            const short = pending[1]! & 127,
                extra = short === 126 ? 2 : short === 127 ? 8 : 0,
                start = 2 + extra + 4
            if (pending.length < start) return
            const length =
                extra === 0 ? short : extra === 2 ? pending.readUInt16BE(2) : Number(pending.readBigUInt64BE(2))
            if (pending.length < start + length) return
            const mask = pending.subarray(start - 4, start),
                body = pending.subarray(start, start + length).map((byte, index) => byte ^ mask[index & 3]!)
            const kind = pending[0]! & 15
            if (kind === 1) receive(Buffer.from(body).toString("utf8"))
            if (kind === 8) socket.end(Buffer.from([0x88, 0]))
            pending = pending.subarray(start + length)
        }
    })
}

/** A deployment that speaks only what one live query needs, and answers it with the version set at the time */
async function deployment() {
    const sockets: Duplex[] = [],
        asked: { path: string; args: unknown }[] = []
    let version = 1
    const server = createServer((_request, response) => response.writeHead(404).end())
    server.on("upgrade", (request, socket: Duplex) => {
        sockets.push(socket)
        socket.on("error", () => {})
        const accept = createHash("sha1")
            .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest("base64")
        socket.write(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
        )
        const none = Buffer.alloc(8).toString("base64"),
            now = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]).toString("base64")
        readFrames(socket, (text) => {
            const message = JSON.parse(text) as {
                type: string
                newVersion: number
                modifications?: { type: string; queryId: number; udfPath: string; args: unknown }[]
            }
            const added = message.modifications?.filter(({ type }) => type === "Add") ?? []
            if (!added.length) return
            for (const { udfPath, args } of added) asked.push({ path: udfPath, args })
            socket.write(
                frame(
                    JSON.stringify({
                        type: "Transition",
                        startVersion: { querySet: 0, identity: 0, ts: none },
                        endVersion: { querySet: message.newVersion, identity: 0, ts: now },
                        modifications: added.map(({ queryId }) => ({
                            type: "QueryUpdated",
                            queryId,
                            value: { version },
                            logLines: [],
                            journal: null,
                        })),
                    }),
                ),
            )
        })
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        asked,
        sockets,
        answer: (next: number) => {
            version = next
        },
        drop: () => sockets.at(-1)!.destroy(),
        close: () => {
            for (const socket of sockets) socket.destroy()
            server.close()
        },
    }
}

// The timeout only bounds a hang. The client itself waits about a second before it connects again
test(
    "the live connection delivers the work signal, reports when it drops and returns, and closes with its subscription",
    { timeout: 30000 },
    async () => {
        const backend = await deployment()
        const values: unknown[] = [],
            connections: boolean[] = [],
            failures: unknown[] = []
        let changed = () => {},
            stopped = false
        const until = async (reached: () => boolean) => {
            while (!reached())
                await new Promise<void>((resolve) => {
                    changed = resolve
                })
        }
        const stop = convexBackendClient(backend.url).subscribe(
            "botService:serviceWorkSignal",
            { key: "synthetic-service-key" },
            (value) => {
                values.push(value)
                changed()
            },
            (error) => {
                failures.push(error)
                changed()
            },
            (connected) => {
                connections.push(connected)
                changed()
            },
        )
        try {
            await until(() => values.length === 1)
            assert.deepEqual(values, [{ version: 1 }])
            assert.deepEqual(backend.asked, [
                { path: "botService:serviceWorkSignal", args: [{ key: "synthetic-service-key" }] },
            ])
            assert.equal(connections.at(-1), true)
            backend.answer(2)
            backend.drop()
            await until(() => values.length === 2)
            assert.deepEqual(values, [{ version: 1 }, { version: 2 }])
            // Each state is reported once: Not connected yet, connected, dropped and back
            assert.deepEqual(connections, [false, true, false, true])
            assert.deepEqual(failures, [])
            const last = backend.sockets.at(-1)!
            stopped = true
            stop()
            if (!last.destroyed) await once(last, "close")
            assert.equal(backend.sockets.length, 2)
        } finally {
            if (!stopped) stop()
            backend.close()
        }
    },
)
