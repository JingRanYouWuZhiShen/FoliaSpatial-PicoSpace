package com.cybermusic.foliaspatial

import com.cybermusic.foliaspatial.node.FoliaNodeRuntime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

class ExampleUnitTest {
    @Test
    fun extractZipStreamSafely_extractsValidEntriesAndBlocksZipSlip() {
        val tempDir = Files.createTempDirectory("folia_zip_test").toFile()
        try {
            val validZipBytes = ByteArrayOutputStream().also { baos ->
                ZipOutputStream(baos).use { zos ->
                    zos.putNextEntry(ZipEntry("folia-pico-node-server.cjs"))
                    zos.write("console.log('ok');".toByteArray(StandardCharsets.UTF_8))
                    zos.closeEntry()
                }
            }.toByteArray()

            FoliaNodeRuntime.extractZipStreamSafely(ByteArrayInputStream(validZipBytes), tempDir)
            val extracted = File(tempDir, "folia-pico-node-server.cjs")
            assertTrue(extracted.isFile)
            assertEquals("console.log('ok');", extracted.readText(StandardCharsets.UTF_8))

            val maliciousZipBytes = ByteArrayOutputStream().also { baos ->
                ZipOutputStream(baos).use { zos ->
                    zos.putNextEntry(ZipEntry("../evil.js"))
                    zos.write("boom".toByteArray(StandardCharsets.UTF_8))
                    zos.closeEntry()
                }
            }.toByteArray()

            try {
                FoliaNodeRuntime.extractZipStreamSafely(ByteArrayInputStream(maliciousZipBytes), tempDir)
                fail("Expected SecurityException on zip-slip entry")
            } catch (_: SecurityException) {
                // Expected
            }
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun bundledNodeAndWebArchives_existAndContainRequiredRuntimeEntries() {
        val assetsDir = File("src/main/assets")
        val nodeZipFile = File(assetsDir, "nodejs-project.zip")
        val webZipFile = File(assetsDir, "web-dist.zip")

        assertTrue("Missing nodejs-project.zip at ${nodeZipFile.absolutePath}", nodeZipFile.isFile)
        assertTrue("Missing web-dist.zip at ${webZipFile.absolutePath}", webZipFile.isFile)

        ZipFile(nodeZipFile).use { zf ->
            assertTrue(zf.getEntry("folia-pico-node-server.cjs") != null)
            assertTrue(zf.getEntry("netease-main/neteaseBackend.cjs") != null)
            assertTrue(zf.getEntry("netease-main/neteaseApiWorker.cjs") != null)
            assertTrue(zf.getEntry("node_modules/@neteasecloudmusicapienhanced/api/package.json") != null)
            assertTrue(zf.getEntry("node_modules/@neteasecloudmusicapienhanced/api/module/login_qr_key.js") != null)
            assertTrue(zf.getEntry("node_modules/@neteasecloudmusicapienhanced/api/module/login_qr_check.js") != null)
        }

        ZipFile(webZipFile).use { zf ->
            assertTrue(zf.getEntry("index.html") != null)
            assertTrue(zf.getEntry("manifest.webmanifest") != null)
            assertTrue(zf.getEntry("sw.js") != null)
        }
    }
}
