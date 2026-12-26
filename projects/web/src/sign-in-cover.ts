import { createContext, useContext, useEffect } from "react"

/** Whether the sign-in is being checked over the page, which nobody sees or uses meanwhile */
export const SignInCoverContext = createContext(false)
/**
 * Drops what an access check opened as soon as the sign-in cover goes up, since the viewer may have lost that access while they were away.
 * Answers whether the cover is up. A page asks for nothing meanwhile, and anew once it is gone
 */
export function useSignInCover(drop: () => void): boolean {
    const covered = useContext(SignInCoverContext)
    useEffect(() => {
        if (covered) drop()
    }, [covered])
    return covered
}
