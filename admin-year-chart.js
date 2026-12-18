const units = ['b1','b2','b3'];
const months = Array.from({length:12}, (_,i) => new Intl.DateTimeFormat('en',{month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(2020,i,1))));
const usd = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2,minimumFractionDigits:0});
const compact = new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});

export function chartValues(rows, mode) {
  return Array.from({length:12}, (_, index) => {
    const row = rows[index] ?? {};
    const set = mode === 'bookings' ? row.bookings : row.revenue;
    const values = units.map(unit => Math.max(0, Number(set?.[unit]) || 0));
    return mode === 'revenue' ? [values.reduce((a,b)=>a+b,0)] : values;
  });
}
function axisStep(max) {
  const raw = max / 4;
  const base = 10 ** Math.floor(Math.log10(Math.max(1,raw)));
  return ([1,2,2.5,5,10].find(n => n*base >= raw) ?? 10) * base;
}
function svgEl(parent, tag, attrs, value) {
  const el = document.createElementNS('http://www.w3.org/2000/svg',tag);
  Object.entries(attrs).forEach(([k,v]) => el.setAttribute(k,String(v)));
  if (value != null) el.textContent = value;
  parent.append(el);
  return el;
}
export function createYearChart(rpc, zone) {
  const by = id => document.getElementById('year-chart-'+id);
  const [year,metric,plot,note,heading,legend,detail,tableSlot] = ['year','metric','plot','note','heading','legend','details','table'].map(by);
  const current = Number(new Intl.DateTimeFormat('en',{year:'numeric',timeZone:zone}).format(new Date()));
  let first = current - 1, last = current, token = '', seq = 0, data = null;
  const cache = new Map();
  function options(selected) {
    const years = Array.from({length:last-first+1},(_,i)=>last-i);
    year.replaceChildren(...years.map(y=>new Option(String(y), String(y))));
    year.value = String(years.includes(selected) ? selected : current);
  }
  function clear() { plot.replaceChildren(); legend.replaceChildren(); tableSlot.replaceChildren(); detail.hidden = true; detail.open = false; }
  function render() {
    const mode = metric.value, money = mode !== 'bookings';
    heading.textContent = mode === 'bookings' ? 'Monthly bookings' : mode === 'revenue' ? 'Total monthly revenue' : 'Monthly revenue by bungalow';
    if (!data) return;
    clear();
    const series = mode === 'revenue' ? ['total'] : units;
    for (const name of series) {
      const chip = document.createElement('span');
      chip.dataset.series = name;
      chip.textContent = name === 'total' ? 'All bungalows' : name.toUpperCase();
      legend.append(chip);
    }
    const values = chartValues(data.months, mode);
    const max = Math.max(0, ...values.flat());
    note.textContent = (money ? 'Confirmed booking value in USD, not payments received.' : 'Confirmed bookings only.') +
      ' Grouped by arrival month.' + (max === 0 ? ' No confirmed bookings in this view.' : '');
    const format = money ? n => usd.format(n) : n => String(n);
    const svg = svgEl(plot,'svg',{viewBox:'0 0 840 235','aria-hidden':'true'});
    const baseline=202, height=180, left=66, width=756, group=width/12;
    const step = axisStep(max || 4), top = Math.ceil((max || 4)/step)*step;
    for(let tick=0; tick<=top; tick+=step) {
      const y=baseline-height*tick/top;
      svgEl(svg,'line',{x1:left,x2:left+width,y1:y,y2:y,class:'year-chart-grid'});
      svgEl(svg,'text',{x:left-9,y:y+4,'text-anchor':'end'},(money?'$':'')+compact.format(tick));
    }
    const table = document.createElement('table');
    const caption = table.createCaption(); caption.textContent=heading.textContent+' · '+year.value;
    const headers = table.createTHead().insertRow();
    for(const name of ['Month',...series.map(n=>n==='total'?'All bungalows':n.toUpperCase())]){
      const th=document.createElement('th'); th.scope='col'; th.textContent=name; headers.append(th);
    }
    const body=table.createTBody();
    values.forEach((cell,i)=>{
      const x=left+group*(i+.5), w=series.length===1?30:13, gap=3;
      svgEl(svg,'text',{x,y:225,'text-anchor':'middle'},months[i]);
      const tr=body.insertRow(), th=document.createElement('th');
      th.scope='row'; th.textContent=months[i]; tr.append(th);
      cell.forEach((value,j)=>{
        const h=height*value/top;
        const bar=svgEl(svg,'rect',{x:x+(j-(cell.length-1)/2)*(w+gap)-w/2,y:baseline-h,width:w,height:h,rx:Math.min(4,h/2),'data-series':series[j],class:'year-chart-bar'});
        svgEl(bar,'title',{},months[i]+' · '+(series[j]==='total'?'All bungalows':series[j].toUpperCase())+': '+format(value));
        tr.insertCell().textContent=format(value);
      });
    });
    tableSlot.append(table); detail.hidden=false;
  }
  async function load(force=false) {
    if (!token) return;
    const id=++seq, activeToken=token, selected=Number(year.value)||current;
    data=null;
    clear();
    render();
    note.textContent='Loading monthly figures…';
    try {
      const result=(!force && cache.get(selected)) || await rpc('owner_monthly_chart',{report_year:selected},activeToken);
      if(id!==seq) return;
      if(!Array.isArray(result?.months)||result.months.length!==12) throw new Error('Incomplete monthly report');
      first=Math.min(current-1,Number(result.first_year)||current);
      last=Math.max(current,Number(result.last_year)||current);
      cache.set(selected,result);
      options(selected);
      data=result;
      render();
    } catch {
      if(id===seq) note.textContent='Monthly figures are unavailable. Change year or use Refresh to try again.';
    }
  }
  options(current);
  year.addEventListener('change',()=>load());
  metric.addEventListener('change',render);
  return {
    refresh(nextToken) {
      if (token!==nextToken) cache.clear();
      token=nextToken; year.disabled=!token;
      cache.clear();
      return load(true);
    },
    reset() {
      ++seq; token=''; data=null; cache.clear(); first=current-1; last=current;
      year.disabled=true; options(current); metric.value='bookings'; clear(); render(); note.textContent='';
    }
  };
}
