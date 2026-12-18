package org.abis.mobile;

import java.util.List;

/** Persistence for queued work. LocalDb implements it with SQLite; tests use an in-memory version. */
public interface OutboxStore {
    long add(OutboxItem item);

    /** Pending items, oldest first. */
    List<OutboxItem> pending();

    OutboxItem get(long id);

    OutboxItem byClientRef(String clientRef);

    void update(OutboxItem item);
}
