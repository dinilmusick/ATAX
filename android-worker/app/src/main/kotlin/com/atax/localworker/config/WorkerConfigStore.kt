package com.atax.localworker.config

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.parseFleetUrls
import com.atax.localworker.model.sanitizeWorkerId
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class WorkerConfig(
    val workerId: String,
    val serverUrls: List<String>,
    val token: String,
    val autoStartOnBoot: Boolean,
) {
    val serverUrlsText: String
        get() = serverUrls.joinToString(",")
}

class WorkerConfigStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): WorkerConfig {
        val workerId = sanitizeWorkerId(prefs.getString(KEY_WORKER_ID, null) ?: defaultWorkerId())
        val rawUrls = prefs.getString(KEY_SERVER_URLS, null)
            ?: DEFAULT_ATAX_FLEET_URLS.joinToString(",")
        val urls = parseFleetUrls(rawUrls).ifEmpty { DEFAULT_ATAX_FLEET_URLS }
        val token = readToken()
        val autoStart = prefs.getBoolean(KEY_AUTO_START_ON_BOOT, false)
        return WorkerConfig(
            workerId = workerId,
            serverUrls = urls,
            token = token,
            autoStartOnBoot = autoStart,
        )
    }

    fun save(
        workerId: String,
        serverUrlsText: String,
        token: String,
        autoStartOnBoot: Boolean,
    ): WorkerConfig {
        val normalizedId = sanitizeWorkerId(workerId)
        val parsedUrls = parseFleetUrls(serverUrlsText).ifEmpty { DEFAULT_ATAX_FLEET_URLS }
        val trimmedToken = token.trim()

        val editor = prefs.edit()
            .putString(KEY_WORKER_ID, normalizedId)
            .putString(KEY_SERVER_URLS, parsedUrls.joinToString(","))
            .putBoolean(KEY_AUTO_START_ON_BOOT, autoStartOnBoot)

        writeToken(editor, trimmedToken)
        editor.apply()

        return WorkerConfig(
            workerId = normalizedId,
            serverUrls = parsedUrls,
            token = trimmedToken,
            autoStartOnBoot = autoStartOnBoot,
        )
    }

    private fun readToken(): String {
        val encIv = prefs.getString(KEY_TOKEN_IV, null)
        val encCiphertext = prefs.getString(KEY_TOKEN_ENC, null)
        if (!encIv.isNullOrBlank() && !encCiphertext.isNullOrBlank()) {
            val decrypted = KeystoreTokenCipher.decrypt(encIv, encCiphertext)
            if (decrypted != null) return decrypted
        }
        return prefs.getString(KEY_TOKEN_FALLBACK, "").orEmpty().trim()
    }

    private fun writeToken(editor: android.content.SharedPreferences.Editor, token: String) {
        if (token.isEmpty()) {
            editor.remove(KEY_TOKEN_IV).remove(KEY_TOKEN_ENC).remove(KEY_TOKEN_FALLBACK)
            return
        }
        val encrypted = KeystoreTokenCipher.encrypt(token)
        if (encrypted != null) {
            editor.putString(KEY_TOKEN_IV, encrypted.first)
            editor.putString(KEY_TOKEN_ENC, encrypted.second)
            editor.remove(KEY_TOKEN_FALLBACK)
        } else {
            editor.putString(KEY_TOKEN_FALLBACK, token)
            editor.remove(KEY_TOKEN_IV).remove(KEY_TOKEN_ENC)
        }
    }

    companion object {
        private const val PREFS_NAME = "atax_local_worker_config"
        private const val KEY_WORKER_ID = "worker_id"
        private const val KEY_SERVER_URLS = "server_urls"
        private const val KEY_TOKEN_IV = "worker_token_iv"
        private const val KEY_TOKEN_ENC = "worker_token_enc"
        private const val KEY_TOKEN_FALLBACK = "worker_token_plain"
        private const val KEY_AUTO_START_ON_BOOT = "auto_start_on_boot"

        fun defaultWorkerId(): String {
            val model = Build.MODEL.orEmpty().ifBlank { "phone" }
            val abi = Build.SUPPORTED_ABIS.firstOrNull().orEmpty().ifBlank { "arm64" }
            return sanitizeWorkerId("$model-android-$abi")
        }
    }
}

private object KeystoreTokenCipher {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "atax_worker_token_aes_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private fun getOrCreateKey(): SecretKey? = runCatching {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return@runCatching existing

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        generator.init(spec)
        generator.generateKey()
    }.getOrNull()

    fun encrypt(plaintext: String): Pair<String, String>? = runCatching {
        val key = getOrCreateKey() ?: return@runCatching null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        val ivB64 = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val ctB64 = Base64.encodeToString(ciphertext, Base64.NO_WRAP)
        ivB64 to ctB64
    }.getOrNull()

    fun decrypt(ivB64: String, ctB64: String): String? = runCatching {
        val key = getOrCreateKey() ?: return@runCatching null
        val iv = Base64.decode(ivB64, Base64.NO_WRAP)
        val ciphertext = Base64.decode(ctB64, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }.getOrNull()
}
