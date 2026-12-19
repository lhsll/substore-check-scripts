/**
 *
 * 节点测活 + GPT 检测 合并版(适配 Sub-Store Node.js 版)
 *
 * 基于 xream/scripts 的 http_meta_availability.js 与 http_meta_gpt.js 合并:
 * 一次启动 http-meta(mihomo),同一个实例上先测活、再对通过的节点做 GPT 检测,
 * 省掉第二轮的启动延时与 mihomo 启动开销。
 *
 * 参数与两支原脚本一致:
 * - http_meta_protocol / http_meta_host / http_meta_port / http_meta_authorization
 * - http_meta_start_delay (默认 3000) / http_meta_proxy_timeout (默认 10000)
 * - timeout / retries / retry_delay / concurrency
 * - url / status / method / show_latency / keep_incompatible / include_unsupported_proxy
 * - client / gpt_prefix
 * - cache / disable_failed_cache / ignore_failed_error
 */

async function operator(proxies = [], targetPlatform, env) {
  const cacheEnabled = $arguments.cache
  const disableFailedCache = $arguments.disable_failed_cache || $arguments.ignore_failed_error
  const cache = scriptResourceCache
  const http_meta_host = $arguments.http_meta_host ?? '127.0.0.1'
  const http_meta_port = $arguments.http_meta_port ?? 9876
  const http_meta_protocol = $arguments.http_meta_protocol ?? 'http'
  const http_meta_authorization = $arguments.http_meta_authorization ?? ''
  const http_meta_api = `${http_meta_protocol}://${http_meta_host}:${http_meta_port}`

  const http_meta_start_delay = parseFloat($arguments.http_meta_start_delay ?? 3000)
  const http_meta_proxy_timeout = parseFloat($arguments.http_meta_proxy_timeout ?? 10000)

  const method = $arguments.method || 'head'
  const keepIncompatible = $arguments.keep_incompatible
  const includeUnsupportedProxy = $arguments.include_unsupported_proxy
  const validStatus = new RegExp($arguments.status || '204')
  const url = decodeURIComponent($arguments.url || 'http://connectivitycheck.platform.hicloud.com/generate_204')
  const ua = decodeURIComponent(
    $arguments.ua ||
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Safari/604.1'
  )
  const gptPrefix = $arguments.gpt_prefix ?? '[GPT] '
  const showLatency = $arguments.show_latency === true || $arguments.show_latency === 'true'
  const gptMethod = $arguments.gpt_method || 'get'
  const gptUrl = $arguments.client === 'Android' ? `https://android.chat.openai.com` : `https://ios.chat.openai.com`
  const gptUa =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3.1 Mobile/15E148 Safari/604.1'

  const $ = $substore
  const incompatibleProxies = []
  const internalProxies = []
  const failedProxies = []

  proxies.map((proxy, index) => {
    try {
      const node = ProxyUtils.produce([{ ...proxy }], 'ClashMeta', 'internal', {
        'include-unsupported-proxy': includeUnsupportedProxy,
      })?.[0]
      if (node) {
        if (typeof node.ports === 'string' && node.ports.indexOf(':') > -1) {
          node.ports = node.ports.split(':').join('-')
        }
        for (const key in proxy) {
          if (/^_/i.test(key)) {
            node[key] = proxy[key]
          }
        }
        internalProxies.push({ ...node, _proxies_index: index })
      } else {
        if (keepIncompatible) {
          incompatibleProxies.push(proxy)
        }
      }
    } catch (e) {
      $.error(e)
    }
  })
  $.info(`核心支持节点数: ${internalProxies.length}/${proxies.length}`)
  if (!internalProxies.length) return proxies

  // 批量缓存: 整次运行只读写一次 scriptResourceCache
  const cacheBatchKey = cacheEnabled
    ? `http-meta:combined:batch:${url}:${method}:${validStatus}:${gptUrl}:${gptMethod}`
    : undefined
  const cacheBatch = cacheEnabled ? (cache.get(cacheBatchKey) || {}) : {}
  let cacheDirty = false

  const cacheIdOf = proxy =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(proxy).filter(([key]) => !/^(name|collectionName|subName|id|_.*)$/i.test(key))
      )
    )

  const results = new Map() // proxy -> { latency, gpt, gpt_latency }
  const pending = []
  for (const proxy of internalProxies) {
    const id = cacheIdOf(proxy)
    const cached = cacheEnabled ? cacheBatch[id] : undefined
    if (cacheEnabled && cached) {
      if (cached.latency) {
        results.set(proxy, { latency: cached.latency, gpt: cached.gpt, gpt_latency: cached.gpt_latency })
        $.info(`[${proxy.name}] 使用成功缓存`)
        continue
      } else if (disableFailedCache) {
        $.info(`[${proxy.name}] 不使用失败缓存`)
      } else {
        $.info(`[${proxy.name}] 使用失败缓存`)
        continue
      }
    }
    pending.push(proxy)
  }

  // 全部命中缓存: 直接组装结果, 不启动 http-meta
  if (!pending.length) {
    $.info('所有节点都有有效缓存 完成')
    return buildResult()
  }

  const http_meta_timeout = http_meta_start_delay + pending.length * http_meta_proxy_timeout

  let http_meta_pid
  let http_meta_ports = []
  const res = await http({
    retries: 0,
    timeout: 20000,
    method: 'post',
    url: `${http_meta_api}/start`,
    headers: {
      'Content-type': 'application/json',
      Authorization: http_meta_authorization
    },
    body: JSON.stringify({
      proxies: internalProxies,
      timeout: http_meta_timeout,
    }),
  })
  let body = res.body
  try {
    body = JSON.parse(body)
  } catch (e) {}
  const { ports, pid } = body
  if (!pid || !ports) {
    throw new Error(`======== HTTP META 启动失败 ====\n${body}`)
  }
  http_meta_pid = pid
  http_meta_ports = ports
  $.info(
    `\n======== HTTP META 启动 ====\n[端口] ${ports}\n[PID] ${pid}\n[超时] 若未手动关闭 ${
      Math.round(http_meta_timeout / 60 / 10) / 100
    } 分钟后自动关闭\n`
  )
  $.info(`等待 ${http_meta_start_delay / 1000} 秒后开始检测`)
  await $.wait(http_meta_start_delay)

  const concurrency = parseInt($arguments.concurrency || 10)
  if ($arguments.parallel === 'true' || $arguments.parallel === true) {
    // 同一节点: 测活与 GPT 检测并发发出(同一 mixed 端口), 总耗时取两者较大值
    await executeAsyncTasks(
      pending.map(proxy => () => Promise.all([checkAvailability(proxy), checkGpt(proxy)])),
      { concurrency }
    )
  } else {
    await executeAsyncTasks(
      pending.map(proxy => () => checkAvailability(proxy)),
      { concurrency }
    )
    const gptPending = []
    for (const [proxy, r] of results) {
      if (r.latency && r.gpt === undefined) gptPending.push(proxy)
    }
    const gptConcurrency = parseInt($arguments.gpt_concurrency || concurrency)
    await executeAsyncTasks(
      gptPending.map(proxy => () => checkGpt(proxy)),
      { concurrency: gptConcurrency }
    )
  }

  try {
    const res = await http({
      method: 'post',
      timeout: 20000,
      url: `${http_meta_api}/stop`,
      headers: {
        'Content-type': 'application/json',
        Authorization: http_meta_authorization
      },
      body: JSON.stringify({
        pid: [http_meta_pid],
      }),
    })
    $.info(`\n======== HTTP META 关闭 ====\n${JSON.stringify(res, null, 2)}`)
  } catch (e) {
    $.error(e)
  }

  if (cacheEnabled && cacheDirty) cache.set(cacheBatchKey, cacheBatch)

  return buildResult()

  function buildResult() {
    const out = []
    for (const proxy of internalProxies) {
      const r = results.get(proxy)
      if (!r || !r.latency) continue
      const item = {
        ...ProxyUtils.parse(JSON.stringify(proxy))[0],
        name: `${showLatency ? `[${r.latency}] ` : ''}${proxy.name}`,
        _latency: r.latency,
      }
      if (r.gpt) {
        item.name = `${gptPrefix}${item.name}`
        item._gpt = true
        item._gpt_latency = r.gpt_latency
      }
      out.push(item)
    }
    let sorted = out
    if ($arguments.sort_latency === 'true' || $arguments.sort_latency === true) {
      sorted = [...out].sort((a, b) => {
        const la = a._latency === undefined ? Infinity : Number(a._latency)
        const lb = b._latency === undefined ? Infinity : Number(b._latency)
        return la - lb
      })
    }
    return keepIncompatible ? [...sorted, ...incompatibleProxies] : sorted
  }

  async function checkAvailability(proxy) {
    const id = cacheIdOf(proxy)
    try {
      const index = internalProxies.indexOf(proxy)
      const startedAt = Date.now()
      const res = await http({
        proxy: `http://${http_meta_host}:${http_meta_ports[index]}`,
        method,
        headers: { 'User-Agent': ua },
        url,
      })
      const status = parseInt(res.status || res.statusCode || 200)
      const latency = `${Date.now() - startedAt}`
      $.info(`[${proxy.name}] status: ${status}, latency: ${latency}`)
      if (validStatus.test(status)) {
        const r = results.get(proxy) || {}
        r.latency = latency
        results.set(proxy, r)
        if (cacheEnabled) {
          const prev = cacheBatch[id] || {}
          cacheBatch[id] = { ...prev, latency }
          cacheDirty = true
        }
      } else {
        if (cacheEnabled) {
          cacheBatch[id] = {}
          cacheDirty = true
        }
        failedProxies.push(proxy)
      }
    } catch (e) {
      $.error(`[${proxy.name}] ${e.message ?? e}`)
      if (cacheEnabled) {
        cacheBatch[id] = {}
        cacheDirty = true
      }
      failedProxies.push(proxy)
    }
  }

  async function checkGpt(proxy) {
    const id = cacheIdOf(proxy)
    try {
      const index = internalProxies.indexOf(proxy)
      const startedAt = Date.now()
      const res = await http({
        proxy: `http://${http_meta_host}:${http_meta_ports[index]}`,
        method: gptMethod,
        headers: { 'User-Agent': gptUa },
        url: gptUrl,
      })
      const status = parseInt(res.status || res.statusCode || 200)
      let body = String(res.body ?? res.rawBody)
      try {
        body = JSON.parse(body)
      } catch (e) {}
      const msg = body?.error?.code || body?.error?.error_type || body?.cf_details
      const latency = Date.now() - startedAt
      $.info(`[${proxy.name}] status: ${status}, msg: ${msg}, latency: ${latency}`)
      const r = results.get(proxy) || {}
      if (status == 403 && !/unsupported_country/.test(msg)) {
        r.gpt = true
        r.gpt_latency = latency
        results.set(proxy, r)
        if (cacheEnabled) {
          const prev = cacheBatch[id] || {}
          cacheBatch[id] = { ...prev, gpt: true, gpt_latency: latency }
          cacheDirty = true
        }
      } else {
        r.gpt = false
        results.set(proxy, r)
        if (cacheEnabled) {
          const prev = cacheBatch[id] || {}
          cacheBatch[id] = { ...prev, gpt: false }
          cacheDirty = true
        }
      }
    } catch (e) {
      $.error(`[${proxy.name}] ${e.message ?? e}`)
      const r = results.get(proxy) || {}
      r.gpt = false
      results.set(proxy, r)
      if (cacheEnabled) {
        const prev = cacheBatch[id] || {}
        cacheBatch[id] = { ...prev, gpt: false }
        cacheDirty = true
      }
    }
  }

  async function http(opt = {}) {
    const METHOD = opt.method || $arguments.method || 'get'
    const TIMEOUT = parseFloat(opt.timeout || $arguments.timeout || 5000)
    const RETRIES = parseFloat(opt.retries ?? $arguments.retries ?? 1)
    const RETRY_DELAY = parseFloat(opt.retry_delay ?? $arguments.retry_delay ?? 1000)
    let count = 0
    const fn = async () => {
      try {
        return await $.http[METHOD]({ ...opt, timeout: TIMEOUT })
      } catch (e) {
        if (count < RETRIES) {
          count++
          const delay = RETRY_DELAY * count
          await $.wait(delay)
          return await fn()
        } else {
          throw e
        }
      }
    }
    return await fn()
  }

  function executeAsyncTasks(tasks, { wrap, result, concurrency = 1 } = {}) {
    return new Promise(async (resolve, reject) => {
      try {
        let running = 0
        const results_ = []
        let index = 0
        function executeNextTask() {
          while (index < tasks.length && running < concurrency) {
            const taskIndex = index++
            const currentTask = tasks[taskIndex]
            running++
            currentTask()
              .then(data => {
                if (result) results_[taskIndex] = wrap ? { data } : data
              })
              .catch(error => {
                if (result) results_[taskIndex] = wrap ? { error } : error
              })
              .finally(() => {
                running--
                executeNextTask()
              })
          }
          if (running === 0) {
            return resolve(result ? results_ : undefined)
          }
        }
        await executeNextTask()
      } catch (e) {
        reject(e)
      }
    })
  }
}
