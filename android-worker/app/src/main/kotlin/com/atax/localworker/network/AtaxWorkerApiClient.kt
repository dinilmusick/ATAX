package com.atax.localworker.network

import com.atax.localworker.model.ATAX_JSON
import com.atax.localworker.model.AndroidAutomationResultRequest
import com.atax.localworker.model.AndroidAutomationResultResponse
import com.atax.localworker.model.AndroidCapabilitiesReportRequest
import com.atax.localworker.model.AndroidCapabilitiesResponse
import com.atax.localworker.model.AndroidCommandsResponse
import com.atax.localworker.model.CancelAwareResponse
import com.atax.localworker.model.CompleteJobRequest
import com.atax.localworker.model.DEFAULT_ATAX_FLEET_URLS
import com.atax.localworker.model.EnrollStartRequest
import com.atax.localworker.model.EnrollStartResponse
import com.atax.localworker.model.MessagesResponse
import com.atax.localworker.model.SendMessageRequest
import com.atax.localworker.model.SendMessageResponse
import com.atax.localworker.model.FleetResponse
import com.atax.localworker.model.HeartbeatRequest
import com.atax.localworker.model.LogReportRequest
import com.atax.localworker.model.PollRequest
import com.atax.localworker.model.PollResponse
import com.atax.localworker.model.RegisterResponse
import com.atax.localworker.model.StepReportRequest
import com.atax.localworker.model.WorkerRegistrationRequest
import com.atax.localworker.model.parseFleetUrls
import kotlinx.serialization.KSerializer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class AtaxApiException(
    val statusCode: Int,
    override val message: String,
) : IOException(message) {
    val isFatalClientError: Boolean
        get() = statusCode in setOf(400, 401, 403)
}

class FleetRouter(initialUrls: List<String> = DEFAULT_ATAX_FLEET_URLS) {
    private val lock = Any()
    private val urls = LinkedHashSet<String>()
    private var activeUrl: String? = null
    private var cursor = 0

    init {
        seed(initialUrls)
    }

    fun seed(initialUrls: List<String>) {
        synchronized(lock) {
            urls.clear()
            for (u in parseFleetUrls(initialUrls.joinToString(","))) {
                urls.add(u)
            }
            if (urls.isEmpty()) {
                urls.addAll(DEFAULT_ATAX_FLEET_URLS)
            }
            if (activeUrl == null || !urls.contains(activeUrl)) {
                activeUrl = urls.firstOrNull()
            }
            cursor = 0
        }
    }

    fun mergeFleet(discoveredUrls: List<String>): List<String> {
        synchronized(lock) {
            for (u in parseFleetUrls(discoveredUrls.joinToString(","))) {
                urls.add(u)
            }
            if (activeUrl == null) {
                activeUrl = urls.firstOrNull()
            }
            return urls.toList()
        }
    }

    fun addOrUpdateUrl(url: String, status: String?): List<String> {
        val cleaned = url.trim().trimEnd('/')
        if (!cleaned.startsWith("https://")) return snapshotUrls()
        synchronized(lock) {
            if (status == "disabled" || status == "offline") {
                val list = urls.toMutableList()
                if (list.remove(cleaned) && list.isNotEmpty()) {
                    urls.clear()
                    urls.addAll(list)
                    urls.add(cleaned)
                }
                if (activeUrl == cleaned) {
                    activeUrl = urls.firstOrNull()
                }
            } else {
                urls.add(cleaned)
            }
            return urls.toList()
        }
    }

    fun snapshotUrls(): List<String> = synchronized(lock) { urls.toList() }

    fun currentActiveUrl(): String? = synchronized(lock) { activeUrl ?: urls.firstOrNull() }

    fun markSuccess(url: String) {
        synchronized(lock) {
            urls.add(url)
            activeUrl = url
        }
    }

    fun orderedCandidates(rotate: Boolean = false): List<String> {
        synchronized(lock) {
            val base = urls.toList()
            if (base.size <= 1) return base
            if (rotate) {
                val idx = cursor % base.size
                cursor += 1
                return base.drop(idx) + base.take(idx)
            }
            val current = activeUrl ?: base.first()
            return if (base.contains(current)) {
                listOf(current) + base.filterNot { it == current }
            } else {
                base
            }
        }
    }
}

interface WorkerApiClient {
    val router: FleetRouter
    fun register(request: WorkerRegistrationRequest): RegisterResponse
    fun heartbeat(request: HeartbeatRequest)
    fun pollNextJob(request: PollRequest): PollResponse
    fun reportStep(jobId: String, request: StepReportRequest): CancelAwareResponse
    fun appendLog(jobId: String, request: LogReportRequest): CancelAwareResponse
    fun completeJob(jobId: String, request: CompleteJobRequest)
    fun verifyFleet(): FleetResponse
    fun startEnrollment(request: EnrollStartRequest): EnrollStartResponse =
        throw UnsupportedOperationException("startEnrollment not implemented")
    fun openEnrollEventStream(sessionId: String, pairSecret: String, baseUrl: String, listener: EventSourceListener): EventSource =
        throw UnsupportedOperationException("openEnrollEventStream not implemented")
    fun openEventStream(workerId: String, baseUrl: String, listener: EventSourceListener): EventSource
    fun listMessages(workerId: String, limit: Int = 100): MessagesResponse = MessagesResponse(workerId = workerId)
    fun sendMessage(request: SendMessageRequest): SendMessageResponse =
        throw UnsupportedOperationException("sendMessage not implemented")
    fun listAndroidCommands(workerId: String, pendingOnly: Boolean = true, limit: Int = 25): AndroidCommandsResponse =
        AndroidCommandsResponse(workerId = workerId)
    fun reportAndroidCommandResult(commandId: String, request: AndroidAutomationResultRequest): AndroidAutomationResultResponse =
        AndroidAutomationResultResponse(ok = true)
    fun reportAndroidCapabilities(request: AndroidCapabilitiesReportRequest): AndroidCapabilitiesResponse =
        AndroidCapabilitiesResponse(ok = true)
    fun downloadBytes(url: String, onStream: (java.io.InputStream) -> Unit)
}

class OkHttpAtaxWorkerApiClient(
    initialUrls: List<String>,
    private val tokenProvider: () -> String,
) : WorkerApiClient {

    override val router: FleetRouter = FleetRouter(initialUrls)

    private val apiClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(25, TimeUnit.SECONDS)
        .callTimeout(35, TimeUnit.SECONDS)
        .build()

    private val sseClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    private val archiveClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    override fun register(request: WorkerRegistrationRequest): RegisterResponse {
        val res = postJson(
            path = "/api/local-workers/register",
            body = request,
            reqSerializer = WorkerRegistrationRequest.serializer(),
            resSerializer = RegisterResponse.serializer(),
            rotate = true,
        )
        if (res.fleetUrls.isNotEmpty()) {
            router.mergeFleet(res.fleetUrls)
        }
        return res
    }

    override fun heartbeat(request: HeartbeatRequest) {
        executeRequest(
            method = "POST",
            path = "/api/local-workers/heartbeat",
            jsonBody = ATAX_JSON.encodeToString(HeartbeatRequest.serializer(), request),
            rotate = false,
        )
    }

    override fun pollNextJob(request: PollRequest): PollResponse =
        postJson(
            path = "/api/local-workers/poll",
            body = request,
            reqSerializer = PollRequest.serializer(),
            resSerializer = PollResponse.serializer(),
            rotate = false,
        )

    override fun reportStep(jobId: String, request: StepReportRequest): CancelAwareResponse =
        postJson(
            path = "/api/local-workers/jobs/${encodeSegment(jobId)}/step",
            body = request,
            reqSerializer = StepReportRequest.serializer(),
            resSerializer = CancelAwareResponse.serializer(),
            rotate = false,
        )

    override fun appendLog(jobId: String, request: LogReportRequest): CancelAwareResponse =
        postJson(
            path = "/api/local-workers/jobs/${encodeSegment(jobId)}/log",
            body = request,
            reqSerializer = LogReportRequest.serializer(),
            resSerializer = CancelAwareResponse.serializer(),
            rotate = false,
        )

    override fun completeJob(jobId: String, request: CompleteJobRequest) {
        executeRequest(
            method = "POST",
            path = "/api/local-workers/jobs/${encodeSegment(jobId)}/complete",
            jsonBody = ATAX_JSON.encodeToString(CompleteJobRequest.serializer(), request),
            rotate = false,
        )
    }

    override fun verifyFleet(): FleetResponse {
        val raw = executeRequest(
            method = "GET",
            path = "/api/local-workers/fleet",
            jsonBody = null,
            rotate = false,
        )
        val res = ATAX_JSON.decodeFromString(FleetResponse.serializer(), raw)
        if (res.fleetUrls.isNotEmpty()) {
            router.mergeFleet(res.fleetUrls)
        }
        return res
    }

    override fun startEnrollment(request: EnrollStartRequest): EnrollStartResponse {
        val res = postJson(
            path = "/api/local-workers/enroll/start",
            body = request,
            reqSerializer = EnrollStartRequest.serializer(),
            resSerializer = EnrollStartResponse.serializer(),
            rotate = true,
        )
        if (res.fleetUrls.isNotEmpty()) {
            router.mergeFleet(res.fleetUrls)
        }
        return res
    }

    override fun openEnrollEventStream(
        sessionId: String,
        pairSecret: String,
        baseUrl: String,
        listener: EventSourceListener,
    ): EventSource {
        val encodedId = URLEncoder.encode(sessionId, "UTF-8")
        val req = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/local-workers/enroll/events?sessionId=$encodedId")
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .header("X-ATAX-Pair-Secret", pairSecret)
            .get()
            .build()
        return EventSources.createFactory(sseClient).newEventSource(req, listener)
    }

    override fun openEventStream(
        workerId: String,
        baseUrl: String,
        listener: EventSourceListener,
    ): EventSource {
        val token = tokenProvider().trim()
        val encodedId = URLEncoder.encode(workerId, "UTF-8")
        val req = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/api/local-workers/events?workerId=$encodedId")
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .apply {
                if (token.isNotEmpty()) {
                    header("Authorization", "Bearer $token")
                }
            }
            .get()
            .build()
        return EventSources.createFactory(sseClient).newEventSource(req, listener)
    }

    override fun listMessages(workerId: String, limit: Int): MessagesResponse {
        val encodedId = URLEncoder.encode(workerId, "UTF-8")
        val raw = executeRequest(
            method = "GET",
            path = "/api/local-workers/messages?workerId=$encodedId&limit=$limit",
            jsonBody = null,
            rotate = false,
        )
        return ATAX_JSON.decodeFromString(MessagesResponse.serializer(), raw)
    }

    override fun sendMessage(request: SendMessageRequest): SendMessageResponse =
        postJson(
            path = "/api/local-workers/messages",
            body = request,
            reqSerializer = SendMessageRequest.serializer(),
            resSerializer = SendMessageResponse.serializer(),
            rotate = false,
        )

    override fun listAndroidCommands(workerId: String, pendingOnly: Boolean, limit: Int): AndroidCommandsResponse {
        val encodedId = URLEncoder.encode(workerId, "UTF-8")
        val raw = executeRequest(
            method = "GET",
            path = "/api/local-workers/android/commands?workerId=$encodedId&pendingOnly=$pendingOnly&limit=$limit",
            jsonBody = null,
            rotate = false,
        )
        return ATAX_JSON.decodeFromString(AndroidCommandsResponse.serializer(), raw)
    }

    override fun reportAndroidCommandResult(
        commandId: String,
        request: AndroidAutomationResultRequest,
    ): AndroidAutomationResultResponse =
        postJson(
            path = "/api/local-workers/android/commands/${encodeSegment(commandId)}/result",
            body = request,
            reqSerializer = AndroidAutomationResultRequest.serializer(),
            resSerializer = AndroidAutomationResultResponse.serializer(),
            rotate = false,
        )

    override fun reportAndroidCapabilities(
        request: AndroidCapabilitiesReportRequest,
    ): AndroidCapabilitiesResponse =
        postJson(
            path = "/api/local-workers/android/capabilities",
            body = request,
            reqSerializer = AndroidCapabilitiesReportRequest.serializer(),
            resSerializer = AndroidCapabilitiesResponse.serializer(),
            rotate = false,
        )

    override fun downloadBytes(url: String, onStream: (java.io.InputStream) -> Unit) {
        val req = Request.Builder().url(url).get().build()
        archiveClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw AtaxApiException(resp.code, "Archive download failed (HTTP ${resp.code})")
            }
            val body = resp.body ?: throw IOException("Empty archive response body")
            body.byteStream().use(onStream)
        }
    }

    private fun <Req, Res> postJson(
        path: String,
        body: Req,
        reqSerializer: KSerializer<Req>,
        resSerializer: KSerializer<Res>,
        rotate: Boolean,
    ): Res {
        val encoded = ATAX_JSON.encodeToString(reqSerializer, body)
        val raw = executeRequest("POST", path, encoded, rotate)
        return ATAX_JSON.decodeFromString(resSerializer, raw)
    }

    private fun executeRequest(
        method: String,
        path: String,
        jsonBody: String?,
        rotate: Boolean,
    ): String {
        val token = tokenProvider().trim()
        val candidates = router.orderedCandidates(rotate = rotate)
        var lastException: Exception? = null

        for (baseUrl in candidates) {
            try {
                val builder = Request.Builder()
                    .url("$baseUrl$path")
                    .header("Accept", "application/json")
                if (token.isNotEmpty()) {
                    builder.header("Authorization", "Bearer $token")
                }
                if (method == "POST") {
                    val reqBody = (jsonBody ?: "{}").toRequestBody(JSON_MEDIA_TYPE)
                    builder.post(reqBody)
                } else {
                    builder.get()
                }
                apiClient.newCall(builder.build()).execute().use { resp ->
                    val responseText = resp.body?.string().orEmpty()
                    if (resp.isSuccessful) {
                        router.markSuccess(baseUrl)
                        return responseText
                    }
                    val apiErr = AtaxApiException(
                        resp.code,
                        "HTTP ${resp.code} $path ($baseUrl): ${responseText.take(180)}",
                    )
                    if (apiErr.isFatalClientError) {
                        throw apiErr
                    }
                    lastException = apiErr
                }
            } catch (err: AtaxApiException) {
                if (err.isFatalClientError) throw err
                lastException = err
            } catch (err: Exception) {
                lastException = err
            }
        }
        throw lastException ?: IOException("All ATAX Worker URLs failed for $path")
    }

    private fun encodeSegment(value: String): String =
        URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    companion object {
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
