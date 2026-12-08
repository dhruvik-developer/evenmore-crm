import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * `?open=<id>` on a list screen opens that record's detail (global search and
 * other deep links). Opens once per navigation, as soon as the record is in
 * `records`, so closing the panel does not re-open it when the list refreshes.
 */
export function useOpenRecordParam(records, onOpen, param = 'open') {
  const location = useLocation();
  const id = new URLSearchParams(location.search).get(param);
  const handled = useRef(null);
  useEffect(() => {
    if (!id) return;
    const key = `${location.key}:${id}`;
    if (handled.current === key) return;
    const match = (records || []).find((row) => String(row.id) === String(id));
    if (match) {
      handled.current = key;
      onOpen(match);
    }
  }, [id, location.key, records, onOpen]);
}

export default useOpenRecordParam;
