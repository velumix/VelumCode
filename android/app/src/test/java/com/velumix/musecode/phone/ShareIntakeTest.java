package com.velumix.musecode.phone;

import android.content.Intent;
import android.net.Uri;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ShareIntakeTest {

    @Test public void extractsSharedSubjectAndTextWithLengthCap() {
        Intent intent = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_SUBJECT, "Build failure")
                .putExtra(Intent.EXTRA_TEXT, "https://github.com/velumix/VelumCode/issues/1");
        assertEquals("Build failure\nhttps://github.com/velumix/VelumCode/issues/1",
                ShareIntake.extractSharedText(intent));

        Intent duplicateSubject = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_SUBJECT, "Hello")
                .putExtra(Intent.EXTRA_TEXT, "Hello world");
        assertEquals("Hello world", ShareIntake.extractSharedText(duplicateSubject));

        Intent oversized = new Intent(Intent.ACTION_SEND)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, "x".repeat(ShareIntake.MAX_SHARED_TEXT_CHARS + 500));
        assertEquals(ShareIntake.MAX_SHARED_TEXT_CHARS, ShareIntake.extractSharedText(oversized).length());
    }

    @Test public void acceptsOnlyContentUrisForSharedImages() {
        Intent fileIntent = new Intent(Intent.ACTION_SEND)
                .setType("image/png")
                .putExtra(Intent.EXTRA_STREAM, Uri.parse("file:///sdcard/secret.png"));
        assertNull(ShareIntake.extractSharedImageUri(fileIntent));

        Intent contentIntent = new Intent(Intent.ACTION_SEND)
                .setType("image/png")
                .putExtra(Intent.EXTRA_STREAM, Uri.parse("content://media/external/images/42"));
        assertEquals(Uri.parse("content://media/external/images/42"),
                ShareIntake.extractSharedImageUri(contentIntent));
    }

    @Test public void validatesImageMimeAndSanitizesFilenames() {
        assertTrue(ShareIntake.isAllowedImageMime("image/png"));
        assertTrue(ShareIntake.isAllowedImageMime("image/jpeg"));
        assertTrue(ShareIntake.isAllowedImageMime("image/webp"));
        assertFalse(ShareIntake.isAllowedImageMime("image/svg+xml"));
        assertFalse(ShareIntake.isAllowedImageMime("text/html"));
        assertEquals("my_screenshot1.png", ShareIntake.sanitizeFilename("..my screenshot/1?.png"));
    }
}
