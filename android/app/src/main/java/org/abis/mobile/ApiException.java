package org.abis.mobile;

import java.io.IOException;

/** An ABIS server error. status == 0 means the server could not be reached. */
public class ApiException extends IOException {
    public final int status;

    public ApiException(int status, String message) {
        super(message);
        this.status = status;
    }

    /** Server unreachable or temporarily failing: keep the item queued and retry later. */
    public boolean isTransient() {
        return status == 0 || status == 408 || status == 429 || status >= 500;
    }

    public boolean isAuth() {
        return status == 401;
    }
}
