package com.upyman.loopbody;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/** Only camera output created by this client may be shared; no arbitrary filesystem paths. */
public final class PhotoProvider extends ContentProvider {
    static final String AUTHORITY = "com.upyman.loopbody.photos";
    static Uri create(Context context) throws IOException {
        File directory = new File(context.getCacheDir(), "camera-photos");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("camera cache unavailable");
        File[] old = directory.listFiles();
        if (old != null) for (File item : old) {
            if (System.currentTimeMillis() - item.lastModified() > 24L * 60 * 60 * 1000) item.delete();
        }
        File photo = new File(directory, UUID.randomUUID() + ".jpg");
        if (!photo.createNewFile()) throw new IOException("camera output unavailable");
        return Uri.parse("content://" + AUTHORITY + "/" + photo.getName());
    }
    private File path(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (!AUTHORITY.equals(uri.getAuthority()) || uri.getPathSegments().size() != 1 || name == null
                || !name.matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg")) {
            throw new FileNotFoundException("Invalid photo");
        }
        File directory = new File(getContext().getCacheDir(), "camera-photos");
        File file = new File(directory, name);
        if (!file.isFile()) throw new FileNotFoundException("Photo unavailable");
        return file;
    }
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(path(uri), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        try {
            File file = path(uri);
            String[] columns = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
            MatrixCursor cursor = new MatrixCursor(columns);
            Object[] values = new Object[columns.length];
            for (int i = 0; i < columns.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) values[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(columns[i])) values[i] = file.length();
            }
            cursor.addRow(values);
            return cursor;
        } catch (FileNotFoundException e) { return null; }
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) {
        // Camera apps receive a temporary URI grant: only the application itself may delete.
        if (android.os.Binder.getCallingUid() != android.os.Process.myUid()) throw new SecurityException();
        try { return path(uri).delete() ? 1 : 0; } catch (FileNotFoundException e) { return 0; }
    }
}
