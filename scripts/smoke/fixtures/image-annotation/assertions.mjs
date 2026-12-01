import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';

const imageSelector = (focused, id='image-a') => focused
  ? `.playsay-material-focused-image img[data-playsay-annotation-anchor-id="${id}"]`
  : `.playsay-rendered-image img[data-playsay-annotation-anchor-id="${id}"]`;
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

// Independent oracle: fixture intrinsic dimensions plus the browser's CSS content box.
async function raster(page, focused, id='image-a') {
  return page.locator(imageSelector(focused,id)).evaluate(image => {
    const r=image.getBoundingClientRect(), css=getComputedStyle(image);
    const n=v=>parseFloat(v)||0;
    const left=r.left+n(css.borderLeftWidth)+n(css.paddingLeft);
    const top=r.top+n(css.borderTopWidth)+n(css.paddingTop);
    const boxWidth=r.width-n(css.borderLeftWidth)-n(css.borderRightWidth)-n(css.paddingLeft)-n(css.paddingRight);
    const boxHeight=r.height-n(css.borderTopWidth)-n(css.borderBottomWidth)-n(css.paddingTop)-n(css.paddingBottom);
    const scale=(css.objectFit==='cover'?Math.max:Math.min)(boxWidth/image.naturalWidth,boxHeight/image.naturalHeight);
    const width=image.naturalWidth*scale,height=image.naturalHeight*scale;
    return {left:left+(boxWidth-width)/2,top:top+(boxHeight-height)/2,width,height};
  });
}
async function scrollToPoint(page, id, fraction, focused=false) {
  const bounds = await raster(page, focused, id);
  await page.locator(focused ? '.playsay-material-focused-image' : '.playsay-task-document').evaluate((area, y) => {
    area.scrollTop += y - area.getBoundingClientRect().top - area.clientHeight / 2;
  }, bounds.top + bounds.height * fraction);
  await settle(page);
}

async function draw(page, focused, point=[.25,.25], id='image-a') {
  await page.getByTestId('annotation-tool-pen').click();
  await scrollToPoint(page, id, point[1], focused);
  await settle(page);
  const r=await raster(page,focused,id);
  const count=await page.evaluate(()=>window.fixtureElements.length);
  await page.mouse.move(r.left+r.width*point[0],r.top+r.height*point[1]);
  await page.mouse.down();await page.mouse.move(r.left+r.width*point[0]+4,r.top+r.height*point[1]+4);await page.mouse.up();
  await page.waitForFunction(count=>window.fixtureElements.length===count+1,count);
  const element=await page.evaluate(()=>window.fixtureElements.at(-1));
  assert.equal(element.anchorId,id);
  assert.ok(Math.abs(element.points[0].x/1000-point[0])*r.width<=2,'input x is image-relative');
  assert.ok(Math.abs(element.points[0].y/1000-point[1])*r.height<=2,'input y is image-relative');
  await page.getByTestId('annotation-tool-pointer').click();
  return {id:element.id,point,anchor:id};
}
async function aligned(page, focused, drawings) {
  await settle(page);
  for(const drawing of drawings){
    const r=await raster(page,focused,drawing.anchor);
    const index=await page.evaluate(({id,anchor})=>window.fixtureElements.filter(el=>el.anchorId===anchor).findIndex(el=>el.id===id),drawing);
    const actual=await page.locator(`[data-anchor-id="${drawing.anchor}"] path.playsay-annotation-element`).nth(index).evaluate(path=>{
      const p=path.getPointAtLength(0),matrix=path.getScreenCTM();
      return new DOMPoint(p.x,p.y).matrixTransform(matrix).toJSON();
    });
    assert.ok(Math.abs(actual.x-r.left-r.width*drawing.point[0])<=2,`drawing x drift: ${actual.x-r.left-r.width*drawing.point[0]}`);
    assert.ok(Math.abs(actual.y-r.top-r.height*drawing.point[1])<=2,`drawing y drift: ${actual.y-r.top-r.height*drawing.point[1]}`);
  }
}
async function focus(page, id='image-a') {
  await page.getByTestId(`material-image-focus-${id}`).click();
  await page.locator('.playsay-task-board[data-presentation-mode="image-focus"]').waitFor();
  await settle(page);
  const r=await raster(page,true,id);
  const viewport=page.viewportSize();
  // Expanded images use the automatic fit: width in portrait or while at most two screen heights tall, otherwise whole.
  const area=await page.locator('.playsay-material-focused-image').evaluate(node => {
    const css=getComputedStyle(node), n=v=>parseFloat(v)||0, box=node.getBoundingClientRect();
    return {left:box.left+n(css.paddingLeft),top:box.top+n(css.paddingTop),
      width:node.clientWidth-n(css.paddingLeft)-n(css.paddingRight),height:node.clientHeight-n(css.paddingTop)-n(css.paddingBottom)};
  });
  const ratio=r.height/r.width, areaHeight=Math.min(area.height,viewport.height);
  const whole=Math.min(area.width,areaHeight/ratio);
  const expected=viewport.height>viewport.width || area.width*ratio<=2*viewport.height ? area.width
    : viewport.width>=2*viewport.height ? Math.min(area.width,Math.max(whole,area.width-.3*viewport.width)) : whole;
  assert.ok(Math.abs(r.width-expected)<=2,`focused raster width ${r.width}, expected ${expected}: ${JSON.stringify({r,area})}`);
  assert.ok(r.left>=area.left-1 && r.left+r.width<=area.left+area.width+1 && Math.abs((r.left-area.left)-(area.left+area.width-r.left-r.width))<=2,'focused raster is centred inside its area');
  const close=await page.getByTestId('material-focus-close').boundingBox();
  assert.ok(close && close.y>=0 && close.y+close.height<=viewport.height && close.y+close.height<=r.top+1,'close control must not cover the image');
}
async function collapse(page) {
  await page.getByTestId('material-focus-close').click();
  await page.locator('.playsay-task-board[data-presentation-mode="default"]').waitFor();await settle(page);
}

export async function runAssertions(browser, base, output) {
  await mkdir(output,{recursive:true});
  const sheet = await browser.newPage({viewport:{width:1366,height:768}});
  const png = await sheet.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e9f1cc';
    ctx.fillRect(0, 0, 600, 1200);
    ctx.fillStyle = '#174e79';
    ctx.fillRect(24, 1140, 552, 24);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await sheet.route('**/delayed-image.svg', route => route.fulfill({contentType:'image/png', body:Buffer.from(png,'base64')}));
  for (const variant of ['layout=STATIC_IMAGE&single', 'layout=FLOW&single', 'layout=FLOW']) {
    await sheet.goto(`${base}/?delayed&${variant}`);
    let previous;
    for (const height of [1080, 768]) {
      await sheet.setViewportSize({width:1366, height});
      await sheet.locator('svg[data-anchor-id="image-a"]').waitFor();
      await settle(sheet);
      const image = sheet.locator(imageSelector(false));
      const column = await image.evaluate(img => img.parentElement.clientWidth);
      const art = await raster(sheet,false);
      assert.ok(Math.abs(art.height - art.width * 2) <= 2);
      if (variant.startsWith('layout=STATIC_IMAGE')) {
        // Lesson picture page: independent oracle for the automatic fit and no expand control.
        assert.equal(await sheet.locator('[data-testid="material-image-focus-image-a"]').count(), 0, 'picture page has no expand button');
        const area = await sheet.locator('.playsay-task-document').evaluate(node => {
          const css = getComputedStyle(node), n = v => parseFloat(v) || 0;
          return { height: node.clientHeight - n(css.paddingTop) - n(css.paddingBottom) };
        });
        const viewport = sheet.viewportSize();
        const areaHeight = Math.min(area.height, viewport.height);
        const expected = viewport.height > viewport.width || column * 2 <= 2 * viewport.height ? column
          : viewport.width >= 2 * viewport.height ? Math.max(areaHeight / 2, column - .3 * viewport.width)
          : Math.min(column, areaHeight / 2);
        assert.ok(Math.abs(art.width - expected) <= 2, `fitted width ${art.width}, expected ${expected}, column ${column}`);
        const fittedLeft = await sheet.locator('.playsay-rendered-image-static').evaluate(figure => figure.getBoundingClientRect());
        assert.ok(Math.abs((art.left - fittedLeft.left) - (fittedLeft.left + fittedLeft.width - art.left - art.width)) <= 2, 'fitted sheet is centred');
      } else {
        assert.ok(Math.abs(art.width - column) <= 2, `sheet width ${art.width}, column ${column}`);
        if (previous) assert.ok(Math.abs(art.width - previous) <= 1);
        previous = art.width;
      }
      await scrollToPoint(sheet, 'image-a', .96);
      const bottom = await raster(sheet,false);
      const region = await sheet.locator('.playsay-task-document').boundingBox();
      const markY = bottom.top + bottom.height * .96;
      assert.ok(markY >= region.y && markY < region.y + region.height);
      console.log('PNG', variant, height, Math.round(art.width), Math.round(art.height));
    }
  }
  for (const [width, height, expectedMode] of [[3440,1440,'wide'],[844,390,'wide'],[390,844,'width'],[1920,1080,'page']]) {
    await sheet.setViewportSize({width, height});
    await sheet.goto(`${base}/?delayed&layout=STATIC_IMAGE&single&room=fit-${width}`);
    await sheet.locator('svg[data-anchor-id="image-a"]').waitFor();
    await settle(sheet);
    const figure = sheet.locator('.playsay-rendered-image-static');
    assert.equal(await figure.getAttribute('data-image-fit'), expectedMode, `${width}x${height} fit mode`);
    const art = await raster(sheet,false);
    const box = await figure.evaluate(node => node.getBoundingClientRect().toJSON());
    const band = Math.max(art.left - box.left, box.left + box.width - art.left - art.width);
    if (expectedMode === 'wide') assert.ok(band <= .15 * width + 2, `${width}x${height} side band ${band}`);
    if (expectedMode === 'width') assert.ok(band <= 2, `${width}x${height} has no side band`);
    const drawing = await draw(sheet,false,[.5,.95]);
    await aligned(sheet,false,[drawing]);
    await sheet.screenshot({path:`${output}/picture-page-${width}x${height}.png`});
    console.log('FIT', width, height, expectedMode, Math.round(art.width), Math.round(band));
  }
  await sheet.close();
  let cases=0;
  for(const viewport of [{width:1280,height:800},{width:390,height:844}]) {
    for(const size of ['600x1200','1200x600','800x800']) {
      for(const layout of ['FLOW','STATIC_IMAGE']) {
        const page=await browser.newPage({viewport});
        const room=`matrix-${cases}`;
        await page.goto(`${base}/?size=${size}&layout=${layout}&room=${room}`);
        await page.locator('svg[data-anchor-id="image-a"]').waitFor();
        const a=await draw(page,false);
        const before=await page.evaluate(()=>JSON.stringify(window.fixtureElements));
        for(let i=0;i<5;i++) { await focus(page); await aligned(page,true,[a]); await collapse(page); await aligned(page,false,[a]); }
        assert.equal(await page.evaluate(()=>JSON.stringify(window.fixtureElements)),before,'focus must not rewrite saved annotations');
        await focus(page);
        const b=await draw(page,true,[.75,.75]);
        await aligned(page,true,[a,b]);
        await page.setViewportSize({width:viewport.width-30,height:viewport.height-70});await settle(page);await aligned(page,true,[a,b]);
        if(size==='600x1200' && layout==='FLOW') await page.screenshot({path:`${output}/${viewport.width}-focus.png`});
        await collapse(page);await aligned(page,false,[a,b]);
        await page.reload();await page.locator('svg[data-anchor-id="image-a"]').waitFor();await aligned(page,false,[a,b]);
        await page.close();cases++;
      }
    }
  }
  console.log(`${cases} desktop/mobile aspect-ratio/layout cases passed (5 focus cycles, reverse drawing, resize, reload)`);

  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.goto(`${base}/?fit=cover&room=cover`);await page.locator('svg[data-anchor-id="image-a"]').waitFor();
  const cover=await draw(page,false,[.25,.5]);await focus(page);await aligned(page,true,[cover]);await collapse(page);await aligned(page,false,[cover]);
  const generated=await draw(page,false,[.25,.25],'image-b');await focus(page,'image-b');await aligned(page,true,[generated]);
  assert.equal(await page.locator('.playsay-annotation-layer[data-anchor-id]').count(),1,'hidden image anchors must not intercept the focused image');
  await collapse(page);await aligned(page,false,[cover,generated]);await page.close();
  console.log('Cover preview and multiple image/generatedImage anchors passed');

  const delayed=await browser.newPage({viewport:{width:1280,height:800}});
  let release;
  const loaded=new Promise(resolve=>{release=resolve;});
  await delayed.route('**/delayed-image.svg',async route=>{
    await loaded;
    await route.fulfill({contentType:'image/svg+xml',body:await delayed.evaluate(()=>window.fixtureSvg)});
  });
  await delayed.goto(`${base}/?delayed&room=delayed`,{waitUntil:'domcontentloaded'});
  await delayed.locator('img').first().waitFor();
  assert.equal(await delayed.locator('.playsay-annotation-layer[data-anchor-id]').count(),0);
  await delayed.getByTestId('annotation-tool-pen').click();
  const pending=await delayed.locator('img').first().boundingBox();
  await delayed.mouse.click(pending.x+pending.width/2,pending.y+pending.height/2);
  assert.equal(await delayed.evaluate(()=>window.fixtureElements.length),0,'pending image must not create legacy page coordinates');
  release();
  await delayed.locator('svg[data-anchor-id="image-a"]').waitFor();
  const delayedDrawing=await draw(delayed,false);await focus(delayed);await aligned(delayed,true,[delayedDrawing]);
  await delayed.close();
  console.log('Delayed image load and pending-input protection passed');

  const shapes=await browser.newPage({viewport:{width:1280,height:800}});
  await shapes.goto(`${base}/?room=shapes&size=1200x600`);await shapes.locator('svg[data-anchor-id="image-a"]').waitFor();
  await shapes.getByTestId('annotation-tool-rectangle').click();
  const initial=await raster(shapes,false);
  await shapes.mouse.move(initial.left+initial.width*.25,initial.top+initial.height*.25);await shapes.mouse.down();
  await shapes.mouse.move(initial.left+initial.width*.75,initial.top+initial.height*.75);await shapes.mouse.up();
  const rectangle=await shapes.evaluate(()=>window.fixtureElements[0]);
  assert.equal(rectangle.kind,'rectangle');
  const snapshot=JSON.stringify(rectangle);
  await shapes.getByTestId('annotation-tool-pointer').click();await focus(shapes);
  const expanded=await raster(shapes,true);
  const corner=await shapes.locator('[data-anchor-id="image-a"] rect.playsay-annotation-element').evaluate(rect=>{
    const box=rect.getBBox(), matrix=rect.getScreenCTM();
    return {start:new DOMPoint(box.x,box.y).matrixTransform(matrix).toJSON(),end:new DOMPoint(box.x+box.width,box.y+box.height).matrixTransform(matrix).toJSON()};
  });
  for(const [name,fraction] of [['start',.25],['end',.75]]) {
    assert.ok(Math.abs(corner[name].x-expanded.left-expanded.width*fraction)<=2);
    assert.ok(Math.abs(corner[name].y-expanded.top-expanded.height*fraction)<=2);
  }
  await collapse(shapes);
  assert.equal(await shapes.evaluate(()=>JSON.stringify(window.fixtureElements[0])),snapshot);
  await shapes.close();console.log('Rectangle shape preserves both corners and stored geometry');


  // Two real renderers with a synthetic transport; backend authorization is covered separately.
  const sharedContext=await browser.newContext();
  const teacher=await sharedContext.newPage(), student=await sharedContext.newPage(), parallel=await sharedContext.newPage();
  await teacher.setViewportSize({width:1280,height:800});await student.setViewportSize({width:390,height:844});
  await teacher.goto(`${base}/?shared&room=shared`);await student.goto(`${base}/?shared&room=shared`);
  await parallel.goto(`${base}/?shared&room=parallel-student`);
  await teacher.locator('svg[data-anchor-id="image-a"]').waitFor();
  const sharedDrawing=await draw(teacher,false,[.5,.90]);
  await student.waitForFunction(()=>window.fixtureElements.length===1);
  await scrollToPoint(student, 'image-a', .90);
  await aligned(student,false,[sharedDrawing]);
  await teacher.screenshot({path:`${output}/teacher-lower-mark.png`});
  await student.screenshot({path:`${output}/student-lower-mark.png`});
  await focus(teacher);
  await student.locator('.playsay-task-board[data-presentation-mode="image-focus"]').waitFor();
  await aligned(student,true,[sharedDrawing]);
  await student.screenshot({path:`${output}/student-focused-mark.png`});
  const studentDrawing=await draw(student,true,[.75,.75]);
  await teacher.waitForFunction(()=>window.fixtureElements.length===2);
  await aligned(teacher,true,[sharedDrawing,studentDrawing]);
  assert.equal(await parallel.evaluate(()=>window.fixtureElements.length),0,'independent room must stay isolated');
  await student.reload();await student.locator('svg[data-anchor-id="image-a"]').waitFor();
  await aligned(student,false,[sharedDrawing,studentDrawing]);
  await sharedContext.close();
  console.log('Two viewport clients, shared focus/drawing, restoration and independent room passed');

}
