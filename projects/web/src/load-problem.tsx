import { createContext, useContext } from "react"
import type { ReactNode } from "react"

/** Checks the sign-in and loads everything again that failed, wherever a page says that something could not be loaded */
export const LoadAgainContext = createContext<{ retry: () => void; busy: boolean } | undefined>(undefined)

/** Something of a page could not be loaded. children say what */
export function LoadProblem({ children }: { children: ReactNode }) {
    const again = useContext(LoadAgainContext)
    return (
        <p className="notice error" role="alert">
            <span>{children}</span>
            {again && (
                <button type="button" className="secondary" disabled={again.busy} onClick={again.retry}>
                    Try again
                </button>
            )}
        </p>
    )
}
